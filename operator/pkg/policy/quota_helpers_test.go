package policy

import (
	"maps"
	"slices"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/utils/ptr"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func TestIdentityOf(t *testing.T) {
	ws := &waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Annotations: map[string]string{
			waasv1alpha2.AnnotationUsername: "marc",
			waasv1alpha2.AnnotationGroups:   " dev, ops ,,",
		}},
		Spec: waasv1alpha2.WorkspaceSpec{Owner: "uuid-1"},
	}
	id := IdentityOf(ws)
	if id.Owner != "uuid-1" || id.Username != "marc" {
		t.Fatalf("unexpected identity: %+v", id)
	}
	if len(id.Groups) != 2 || id.Groups[0] != "dev" || id.Groups[1] != "ops" {
		t.Fatalf("groups must be trimmed and empties dropped: %v", id.Groups)
	}

	// Direct-kubectl workspace: no annotations. Groups stay empty (the
	// stricter reading) and the owner UUID doubles as the username.
	bare := &waasv1alpha2.Workspace{Spec: waasv1alpha2.WorkspaceSpec{Owner: "uuid-2"}}
	id = IdentityOf(bare)
	if id.Username != "uuid-2" || len(id.Groups) != 0 {
		t.Fatalf("bare workspace identity: %+v", id)
	}
}

func TestDenialError(t *testing.T) {
	d := denyf(ReasonQuotaExceeded, "max %d workspaces", 3)
	if d.Error() != "max 3 workspaces" || d.Reason != ReasonQuotaExceeded {
		t.Fatalf("unexpected denial: %+v", d)
	}
}

func TestClipboardOf(t *testing.T) {
	no := false
	cases := []struct {
		name        string
		pol         *waasv1alpha2.WorkspacePolicy
		copy, paste bool
	}{
		{"nil policy fails closed", nil, false, false},
		{"absent block allows both", &waasv1alpha2.WorkspacePolicy{}, true, true},
		{"explicit denies stick", &waasv1alpha2.WorkspacePolicy{
			Spec: waasv1alpha2.WorkspacePolicySpec{Clipboard: &waasv1alpha2.ClipboardPolicy{
				CopyFromWorkspace: &no,
			}},
		}, false, true},
	}
	for _, tc := range cases {
		if c, p := ClipboardOf(tc.pol); c != tc.copy || p != tc.paste {
			t.Errorf("%s: got copy=%v paste=%v, want %v/%v", tc.name, c, p, tc.copy, tc.paste)
		}
	}
}

// File transfer is opt-in: only an explicit true grants a direction.
func TestAudioOf(t *testing.T) {
	for _, tc := range []struct {
		pol                  *waasv1alpha2.WorkspacePolicy
		playback, microphone bool
	}{
		{nil, false, false},
		{&waasv1alpha2.WorkspacePolicy{}, false, false},
		{&waasv1alpha2.WorkspacePolicy{Spec: waasv1alpha2.WorkspacePolicySpec{Audio: &waasv1alpha2.AudioPolicy{Playback: true}}}, true, false},
		{&waasv1alpha2.WorkspacePolicy{Spec: waasv1alpha2.WorkspacePolicySpec{Audio: &waasv1alpha2.AudioPolicy{Playback: true, Microphone: true}}}, true, true},
	} {
		if p, m := AudioOf(tc.pol); p != tc.playback || m != tc.microphone {
			t.Errorf("AudioOf(%+v) = %v/%v, want %v/%v", tc.pol, p, m, tc.playback, tc.microphone)
		}
	}
}

func TestFileTransferOf(t *testing.T) {
	cases := []struct {
		name             string
		pol              *waasv1alpha2.WorkspacePolicy
		upload, download bool
	}{
		{"nil policy fails closed", nil, false, false},
		{"absent block denies both", &waasv1alpha2.WorkspacePolicy{}, false, false},
		{"explicit grant sticks", &waasv1alpha2.WorkspacePolicy{
			Spec: waasv1alpha2.WorkspacePolicySpec{FileTransfer: &waasv1alpha2.FileTransferPolicy{Download: true}},
		}, false, true},
	}
	for _, tc := range cases {
		if u, d := FileTransferOf(tc.pol); u != tc.upload || d != tc.download {
			t.Errorf("%s: got upload=%v download=%v, want %v/%v", tc.name, u, d, tc.upload, tc.download)
		}
	}
	capped := &waasv1alpha2.WorkspacePolicy{Spec: waasv1alpha2.WorkspacePolicySpec{FileTransfer: &waasv1alpha2.FileTransferPolicy{MaxUploadBytes: new(int64(2048))}}}
	if got := [...]int64{MaxUploadBytesOf(nil), MaxUploadBytesOf(&waasv1alpha2.WorkspacePolicy{}), MaxUploadBytesOf(capped)}; got != [...]int64{0, 0, 2048} {
		t.Errorf("MaxUploadBytesOf: got %v, want [0 0 2048]", got)
	}
	if got := WatermarkOf(nil); got != "" {
		t.Errorf("nil policy must carry no watermark, got %q", got)
	}
	if got := WatermarkOf(&waasv1alpha2.WorkspacePolicy{Spec: waasv1alpha2.WorkspacePolicySpec{Watermark: "x {user}"}}); got != "x {user}" {
		t.Errorf("watermark must pass through untouched, got %q", got)
	}
}

func TestInventoryOwnerLoads(t *testing.T) {
	now := metav1.Now()
	tpl := waasv1alpha2.WorkspaceTemplate{
		ObjectMeta: metav1.ObjectMeta{Name: "tpl"},
		Spec: waasv1alpha2.WorkspaceTemplateSpec{
			Resources: corev1.ResourceRequirements{
				Limits: corev1.ResourceList{corev1.ResourceCPU: resource.MustParse("1"), corev1.ResourceMemory: resource.MustParse("1Gi")},
			},
		},
	}
	tpl.Spec.EnsureHomeClaimTemplate().Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("20Gi")}
	ephemeral := waasv1alpha2.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: "scratch"}}
	ephemeral.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: ptr.To(false)}
	mkWS := func(name, owner, ref, volume string) waasv1alpha2.Workspace {
		return waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "waas"},
			Spec:       waasv1alpha2.WorkspaceSpec{Owner: owner, TemplateRef: ref, TargetNamespace: "ns1", HomeVolumeName: volume},
		}
	}
	mkPVC := func(name, owner, size string, retained bool) corev1.PersistentVolumeClaim {
		pvc := corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Namespace: "ns1", Name: name, Labels: map[string]string{waasv1alpha2.LabelOwner: owner}},
			Spec: corev1.PersistentVolumeClaimSpec{
				Resources: corev1.VolumeResourceRequirements{
					Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)},
				},
			},
		}
		if retained {
			pvc.Labels[waasv1alpha2.LabelRetained] = "true"
		}
		return pvc
	}
	deleting := mkWS("dying", "me", "tpl", "")
	deleting.DeletionTimestamp = &now
	going := mkPVC("going", "me", "5Gi", true)
	going.DeletionTimestamp = &now
	under := mkWS("under-admission", "me", "tpl", "small")

	inv := NewInventory([]waasv1alpha2.Workspace{
		mkWS("mine", "me", "tpl", ""),
		mkWS("orphan", "me", "vanished", ""),      // template gone
		mkWS("reattached", "me", "tpl", "big"),    // relabeled live by the operator
		mkWS("admitted", "me", "tpl", "pending"),  // not reconciled yet: still labeled retained
		mkWS("scratch", "me", "scratch", "named"), // no persistent home: attaches nothing
		under,
		mkWS("theirs", "other", "tpl", ""),
		deleting,
	}, []waasv1alpha2.WorkspaceTemplate{tpl, ephemeral}, []corev1.PersistentVolumeClaim{
		mkPVC("big", "me", "50Gi", false),
		mkPVC("pending", "me", "7Gi", true),
		mkPVC("named", "me", "3Gi", true),
		mkPVC("small", "me", "5Gi", true),
		mkPVC("kept", "me", "10Gi", true),
		mkPVC("kept-theirs", "other", "40Gi", true),
		going,
	})

	storage := func(loads []Load) (live, retained []string) {
		for _, l := range loads {
			if l.Detached {
				if !l.Paused || !l.CPU.IsZero() {
					t.Fatalf("retained volumes are storage-only detached loads: %+v", l)
				}
				retained = append(retained, l.Storage.String())
			} else {
				live = append(live, l.Storage.String())
			}
		}
		return live, retained
	}

	// The orphan falls back to DefaultHomeSize; attached volumes weigh
	// their real size, once.
	wantLive := []string{"20Gi", waasv1alpha2.DefaultHomeSize, "50Gi", "7Gi", "0"}
	live, retained := storage(inv.OwnerLoads("me", &under, &tpl, nil))
	if !slices.Equal(live, wantLive) || !slices.Equal(retained, []string{"3Gi", "10Gi"}) {
		t.Fatalf("under admission: live %v, retained %v", live, retained)
	}
	if load, _ := inv.LoadOf(&under, &tpl, nil); load.Storage.String() != "5Gi" {
		t.Fatalf("the workspace under admission weighs its attached volume, got %s", load.Storage.String())
	}

	// A template without a persistent home attaches nothing: the volume
	// it names stays a retained one.
	if load, _ := inv.LoadOf(&under, &ephemeral, nil); !load.Storage.IsZero() {
		t.Fatalf("no home, no storage: got %s", load.Storage.String())
	}
	_, retained = storage(inv.OwnerLoads("me", &under, &ephemeral, nil))
	if !slices.Equal(retained, []string{"3Gi", "5Gi", "10Gi"}) {
		t.Fatalf("ephemeral under admission: retained %v", retained)
	}

	// The view: nothing under evaluation.
	live, retained = storage(inv.OwnerLoads("me", nil, nil, nil))
	if !slices.Equal(live, append(wantLive, "5Gi")) || !slices.Equal(retained, []string{"3Gi", "10Gi"}) {
		t.Fatalf("view: live %v, retained %v", live, retained)
	}

	if got := inv.Owners(); !slices.Equal(got, []string{"me", "other"}) {
		t.Fatalf("owners: %v", got)
	}
}

// A workspace without spec.homeVolumeName takes over the existing
// "<workloadName>-home" as the reconciler does: it must weigh once, at
// its real size when larger than the template's.
func TestInventoryDerivedHomeVolume(t *testing.T) {
	sized := func(name, size string) waasv1alpha2.WorkspaceTemplate {
		tpl := waasv1alpha2.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: name}}
		tpl.Spec.EnsureHomeClaimTemplate().Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)}
		return tpl
	}
	small, large := sized("small", "20Gi"), sized("large", "80Gi")
	ws := waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "marc", Namespace: "waas"},
		Spec:       waasv1alpha2.WorkspaceSpec{Owner: "me", TemplateRef: "small", TargetNamespace: "ns1"},
	}
	home := func(owner, size string, labels map[string]string) corev1.PersistentVolumeClaim {
		pvc := corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Namespace: "ns1", Name: "ws-marc-home", Labels: map[string]string{waasv1alpha2.LabelOwner: owner}},
			Spec: corev1.PersistentVolumeClaimSpec{Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)},
			}},
		}
		maps.Copy(pvc.Labels, labels)
		return pvc
	}
	retained := map[string]string{waasv1alpha2.LabelRetained: "true"}
	live := map[string]string{waasv1alpha2.LabelWorkspace: "marc", waasv1alpha2.LabelWorkspaceNamespace: "waas"}
	sibling := map[string]string{waasv1alpha2.LabelWorkspace: "other", waasv1alpha2.LabelWorkspaceNamespace: "waas"}

	for name, tc := range map[string]struct {
		pvc      corev1.PersistentVolumeClaim
		tpl      *waasv1alpha2.WorkspaceTemplate
		want     string // the workspace's storage
		retained int    // retained loads left beside it
	}{
		"re-created over its retained volume": {home("me", "50Gi", retained), &small, "50Gi", 0},
		"retained smaller than the template":  {home("me", "5Gi", retained), &small, "20Gi", 0},
		"live and larger than the template":   {home("me", "50Gi", live), &small, "50Gi", 0},
		"live, switched to a larger template": {home("me", "50Gi", live), &large, "80Gi", 0},
		"retained volume of another owner":    {home("other", "50Gi", retained), &small, "20Gi", 0},
		"live home of a sibling workspace":    {home("me", "50Gi", sibling), &small, "20Gi", 0},
	} {
		// owner "" is the all-owners inventory: other owners' claims are in.
		inv := NewInventory([]waasv1alpha2.Workspace{ws}, []waasv1alpha2.WorkspaceTemplate{small, large}, []corev1.PersistentVolumeClaim{tc.pvc})
		under := ws.DeepCopy()
		under.Spec.TemplateRef = tc.tpl.Name
		if load, _ := inv.LoadOf(under, tc.tpl, nil); load.Storage.String() != tc.want {
			t.Errorf("%s: under admission weighs %s, want %s", name, load.Storage.String(), tc.want)
		}
		if loads := inv.OwnerLoads("me", under, tc.tpl, nil); len(loads) != tc.retained {
			t.Errorf("%s: beside the workspace under admission: %+v", name, loads)
		}
		// The view: the stored workspace is on the small template.
		want := tc.want
		if tc.tpl == &large {
			want = "50Gi"
		}
		loads := inv.OwnerLoads("me", nil, nil, nil)
		if len(loads) != 1+tc.retained || loads[0].Storage.String() != want {
			t.Errorf("%s: view: %+v, want one load of %s", name, loads, want)
		}
	}

	// L3: spec.homeVolumeName naming a claim of another owner attaches nothing.
	named := ws.DeepCopy()
	named.Spec.HomeVolumeName = "ws-marc-home"
	inv := NewInventory(nil, nil, []corev1.PersistentVolumeClaim{home("other", "50Gi", retained)})
	if load, _ := inv.LoadOf(named, &small, nil); load.Storage.String() != "20Gi" {
		t.Errorf("volume of another owner weighed: %s", load.Storage.String())
	}
	if loads := inv.OwnerLoads("other", named, &small, nil); len(loads) != 1 {
		t.Errorf("volume of another owner must stay retained for them: %+v", loads)
	}
}

// A terminating workspace keeping its home weighs it as retained until the
// operator relabels the claim; with delete-home it weighs nothing.
func TestInventoryTerminatingWorkspaceHome(t *testing.T) {
	now := metav1.Now()
	dying := waasv1alpha2.Workspace{
		ObjectMeta: metav1.ObjectMeta{Name: "dying", Namespace: "waas", DeletionTimestamp: &now},
		Spec:       waasv1alpha2.WorkspaceSpec{Owner: "me", TargetNamespace: "ns1", HomeVolumeName: "home"},
	}
	// A live workspace naming the same claim already weighs it.
	sharing := *dying.DeepCopy()
	sharing.Name, sharing.DeletionTimestamp = "sharing", nil
	home := corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{Namespace: "ns1", Name: "home", Labels: map[string]string{waasv1alpha2.LabelOwner: "me"}},
		Spec: corev1.PersistentVolumeClaimSpec{Resources: corev1.VolumeResourceRequirements{
			Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("50Gi")},
		}},
	}
	loads := func(workspaces ...waasv1alpha2.Workspace) []Load {
		return NewInventory(workspaces, nil, []corev1.PersistentVolumeClaim{home}).OwnerLoads("me", nil, nil, nil)
	}

	if got := loads(dying); len(got) != 1 || !got[0].Detached || got[0].Storage.String() != "50Gi" {
		t.Errorf("kept home: want one retained load of 50Gi, got %+v", got)
	}
	// Listed before the live one: order must not count the claim twice.
	if got := loads(dying, sharing); len(got) != 1 || got[0].Detached {
		t.Errorf("claim attached by a live workspace: want its load only, got %+v", got)
	}
	// The finalizer keeps the claim whatever the template now says.
	disabled := false
	homeless := waasv1alpha2.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: "nohome"}}
	homeless.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: &disabled}
	onHomeless := *dying.DeepCopy()
	onHomeless.Spec.TemplateRef = "nohome"
	inv := NewInventory([]waasv1alpha2.Workspace{onHomeless}, []waasv1alpha2.WorkspaceTemplate{homeless}, []corev1.PersistentVolumeClaim{home})
	if got := inv.OwnerLoads("me", nil, nil, nil); len(got) != 1 || !got[0].Detached {
		t.Errorf("home disabled on the template: want one retained load, got %+v", got)
	}

	// The derived "<workload>-home", still labeled for the dying workspace.
	derived := *dying.DeepCopy()
	derived.Spec.HomeVolumeName = ""
	own := *home.DeepCopy()
	own.Name = derived.EffectiveHomeVolumeName()
	own.Labels[waasv1alpha2.LabelWorkspace] = derived.Name
	own.Labels[waasv1alpha2.LabelWorkspaceNamespace] = derived.Namespace
	inv = NewInventory([]waasv1alpha2.Workspace{derived}, nil, []corev1.PersistentVolumeClaim{own})
	if got := inv.OwnerLoads("me", nil, nil, nil); len(got) != 1 || !got[0].Detached {
		t.Errorf("derived home: want one retained load, got %+v", got)
	}

	dying.Annotations = map[string]string{waasv1alpha2.AnnotationDeleteHome: "true"}
	if got := loads(dying); len(got) != 0 {
		t.Errorf("delete-home: want no load, got %+v", got)
	}
}

func TestRemoteWorkspacesAllowed(t *testing.T) {
	if RemoteWorkspacesAllowed(nil) {
		t.Fatal("nil policy must fail closed")
	}
	if RemoteWorkspacesAllowed(&waasv1alpha2.WorkspacePolicy{}) {
		t.Fatal("default must be denied")
	}
	if !RemoteWorkspacesAllowed(&waasv1alpha2.WorkspacePolicy{
		Spec: waasv1alpha2.WorkspacePolicySpec{RemoteWorkspaces: true},
	}) {
		t.Fatal("opt-in must be allowed")
	}
}

func TestNonEmpty(t *testing.T) {
	if nonEmpty("a", "b") != "a" || nonEmpty("", "b") != "b" {
		t.Fatal("nonEmpty precedence broken")
	}
}

// The operator only grows a home: a claim above its template's size stays.
func TestInventoryOversizedHomes(t *testing.T) {
	tpl := waasv1alpha2.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: "tpl"}}
	tpl.Spec.EnsureHomeClaimTemplate().Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("10Gi")}
	var workspaces []waasv1alpha2.Workspace
	var volumes []corev1.PersistentVolumeClaim
	for name, size := range map[string]string{"big": "20Gi", "same": "10Gi", "small": "5Gi"} {
		workspaces = append(workspaces, waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "waas"},
			Spec:       waasv1alpha2.WorkspaceSpec{Owner: "me", TemplateRef: "tpl", HomeVolumeName: name},
		})
		volumes = append(volumes, corev1.PersistentVolumeClaim{
			ObjectMeta: metav1.ObjectMeta{Namespace: "waas", Name: name, Labels: map[string]string{waasv1alpha2.LabelOwner: "me"}},
			Spec: corev1.PersistentVolumeClaimSpec{Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)},
			}},
		})
	}
	// Bigger than the template too, but on their way out.
	now := metav1.Now()
	for _, name := range []string{"terminating", "deleted-volume"} {
		ws := waasv1alpha2.Workspace{
			ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: "waas"},
			Spec:       waasv1alpha2.WorkspaceSpec{Owner: "me", TemplateRef: "tpl", HomeVolumeName: name},
		}
		pvc := *volumes[0].DeepCopy()
		pvc.Name = name
		pvc.Spec.Resources.Requests[corev1.ResourceStorage] = resource.MustParse("20Gi")
		if name == "terminating" {
			ws.DeletionTimestamp = &now
		} else {
			pvc.DeletionTimestamp = &now
		}
		workspaces = append(workspaces, ws)
		volumes = append(volumes, pvc)
	}
	inv := NewInventory(workspaces, []waasv1alpha2.WorkspaceTemplate{tpl}, volumes)

	declared, over := inv.OversizedHomes("tpl")
	if got := over["big"]; declared.String() != "10Gi" || len(over) != 1 || got.String() != "20Gi" {
		t.Fatalf("declared %s, oversized %v", declared.String(), over)
	}
	if _, over := inv.OversizedHomes("vanished"); len(over) != 0 {
		t.Fatalf("no template, nothing to compare: %v", over)
	}
}
