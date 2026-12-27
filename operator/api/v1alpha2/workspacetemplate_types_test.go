package v1alpha2

import (
	"reflect"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func TestEffectiveHomeMountPath(t *testing.T) {
	kasm := WorkspaceProtocol{Name: string(ProtocolKasmVNC), Port: 6901, Default: true}
	vnc := WorkspaceProtocol{Name: "vnc", Port: 5901}
	selkies := WorkspaceProtocol{Name: string(ProtocolSelkies), Port: 3000}
	for name, tc := range map[string]struct {
		spec WorkspaceTemplateSpec
		want string
	}{
		"selkies":               {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{selkies}}, "/config"},
		"vnc":                   {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{vnc}}, "/home/waas_user"},
		"kasmvnc":               {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{kasm}}, "/home/kasm-user"},
		"grandfathered kasmvnc": {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{kasm, vnc}}, "/home/kasm-user"},
		"explicit on kasmvnc":   {WorkspaceTemplateSpec{OS: OSLinux, HomeVolume: &WorkspaceHomeVolume{MountPath: "/home/waas_user"}, Protocols: []WorkspaceProtocol{kasm}}, "/home/waas_user"},
		"explicit on vnc":       {WorkspaceTemplateSpec{OS: OSLinux, HomeVolume: &WorkspaceHomeVolume{MountPath: "/data"}, Protocols: []WorkspaceProtocol{vnc}}, "/data"},
	} {
		if got := tc.spec.EffectiveHomeMountPath(); got != tc.want {
			t.Errorf("%s: EffectiveHomeMountPath() = %q, want %q", name, got, tc.want)
		}
	}
}

// Nothing is synthesized: a template storing no protocol (admitted before
// the field was required) has no default, and reading it must not panic.
func TestDefaultProtocol(t *testing.T) {
	vnc := WorkspaceProtocol{Name: "vnc", Port: 5901}
	rdp := WorkspaceProtocol{Name: "rdp", Port: 3389, Default: true}
	for name, tc := range map[string]struct {
		protocols []WorkspaceProtocol
		want      string
	}{
		"the entry marked default": {[]WorkspaceProtocol{vnc, rdp}, "rdp"},
		"else the first":           {[]WorkspaceProtocol{vnc}, "vnc"},
		"none declared":            {nil, ""},
	} {
		spec := WorkspaceTemplateSpec{OS: OSWindows, Protocols: tc.protocols}
		if got := spec.DefaultProtocol().Name; got != tc.want {
			t.Errorf("%s: DefaultProtocol() = %q, want %q", name, got, tc.want)
		}
	}
}

func TestHomeClaimSpecDefaults(t *testing.T) {
	want := corev1.PersistentVolumeClaimSpec{
		AccessModes: []corev1.PersistentVolumeAccessMode{corev1.ReadWriteOnce},
		Resources: corev1.VolumeResourceRequirements{
			Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(DefaultHomeSize)},
		},
	}
	for name, spec := range map[string]WorkspaceTemplateSpec{
		"no homeVolume":     {},
		"mount path only":   {HomeVolume: &WorkspaceHomeVolume{MountPath: "/data"}},
		"empty claim block": {HomeVolume: &WorkspaceHomeVolume{VolumeClaimTemplate: &HomeVolumeClaimTemplate{}}},
	} {
		if got := spec.HomeClaimSpec(); !reflect.DeepEqual(got, want) {
			t.Errorf("%s: HomeClaimSpec() = %+v, want %+v", name, got, want)
		}
	}
}

// Everything the template declares reaches the claim untouched, the
// fields WaaS does not vet included (volumeName, selector, dataSource).
func TestHomeClaimSpecPassesTheDeclaredSpecThrough(t *testing.T) {
	class, mode := "longhorn", corev1.PersistentVolumeFilesystem
	declared := corev1.PersistentVolumeClaimSpec{
		AccessModes:      []corev1.PersistentVolumeAccessMode{corev1.ReadWriteMany},
		StorageClassName: &class,
		VolumeMode:       &mode,
		VolumeName:       "pv-42",
		Selector:         &metav1.LabelSelector{MatchLabels: map[string]string{"tier": "gold"}},
		DataSource:       &corev1.TypedLocalObjectReference{Kind: "PersistentVolumeClaim", Name: "seed"},
		Resources: corev1.VolumeResourceRequirements{
			Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("20Gi")},
		},
	}
	spec := WorkspaceTemplateSpec{}
	spec.EnsureHomeClaimTemplate().Spec = declared

	got := spec.HomeClaimSpec()
	if !reflect.DeepEqual(got, declared) {
		t.Fatalf("HomeClaimSpec() = %+v, want the declared spec %+v", got, declared)
	}
	got.AccessModes[0] = corev1.ReadWriteOnce
	if spec.HomeClaimTemplate().Spec.AccessModes[0] != corev1.ReadWriteMany {
		t.Fatal("HomeClaimSpec() must return a copy, not alias the template")
	}
}

// The workload mounts the home as a filesystem: a Block claim is the one
// claim field WaaS cannot consume.
func TestHomeClaimViolation(t *testing.T) {
	block, filesystem := corev1.PersistentVolumeBlock, corev1.PersistentVolumeFilesystem
	for name, tc := range map[string]struct {
		mode    *corev1.PersistentVolumeMode
		refused bool
	}{
		"unset":      {nil, false},
		"Filesystem": {&filesystem, false},
		"Block":      {&block, true},
	} {
		spec := WorkspaceTemplateSpec{}
		spec.EnsureHomeClaimTemplate().Spec.VolumeMode = tc.mode
		got := HomeClaimViolation(nil, &spec)
		if tc.refused != strings.Contains(got, "volumeMode") || (!tc.refused && got != "") {
			t.Errorf("%s: HomeClaimViolation() = %q, refused want %v", name, got, tc.refused)
		}
	}
	if got := HomeClaimViolation(nil, &WorkspaceTemplateSpec{}); got != "" {
		t.Errorf("no homeVolume: HomeClaimViolation() = %q, want none", got)
	}

	// An object already stored as Block must stay updatable (a GitOps
	// finalizer removal), but nothing may move into Block.
	withMode := func(mode corev1.PersistentVolumeMode) *WorkspaceTemplateSpec {
		spec := &WorkspaceTemplateSpec{}
		spec.EnsureHomeClaimTemplate().Spec.VolumeMode = &mode
		return spec
	}
	for name, tc := range map[string]struct {
		old, next *WorkspaceTemplateSpec
		refused   bool
	}{
		"update, Block kept":          {withMode(block), withMode(block), false},
		"update, Filesystem to Block": {withMode(filesystem), withMode(block), true},
		"update, Block to Filesystem": {withMode(block), withMode(filesystem), false},
		"update, no home to Block":    {&WorkspaceTemplateSpec{}, withMode(block), true},
		"create, Block (old nil)":     {nil, withMode(block), true},
	} {
		if got := HomeClaimViolation(tc.old, tc.next); tc.refused != strings.Contains(got, "volumeMode") || (!tc.refused && got != "") {
			t.Errorf("%s: HomeClaimViolation() = %q, refused want %v", name, got, tc.refused)
		}
	}
}

// An explicit empty storage class is refused (Kubernetes reads it as "no
// class", not as the default), except on an object that already stores
// one: it must stay updatable (finalizers, metadata, deletion).
func TestHomeClaimViolationRefusesAnEmptyClass(t *testing.T) {
	empty, longhorn := "", "longhorn"
	withClass := func(class *string) *WorkspaceTemplateSpec {
		spec := &WorkspaceTemplateSpec{}
		spec.EnsureHomeClaimTemplate().Spec.StorageClassName = class
		return spec
	}
	for name, tc := range map[string]struct {
		old, next *WorkspaceTemplateSpec // old nil: a create
		refused   bool
	}{
		"create, empty":             {nil, withClass(&empty), true},
		"create, absent":            {nil, withClass(nil), false},
		"create, pinned":            {nil, withClass(&longhorn), false},
		"create, no homeVolume":     {nil, &WorkspaceTemplateSpec{}, false},
		"update, empty kept":        {withClass(&empty), withClass(&empty), false},
		"update, absent to empty":   {withClass(nil), withClass(&empty), true},
		"update, pinned to empty":   {withClass(&longhorn), withClass(&empty), true},
		"update, no home to empty":  {&WorkspaceTemplateSpec{}, withClass(&empty), true},
		"update, empty to pinned":   {withClass(&empty), withClass(&longhorn), false},
		"update, empty to absent":   {withClass(&empty), withClass(nil), false},
		"update, absent, unchanged": {withClass(nil), withClass(nil), false},
	} {
		got := HomeClaimViolation(tc.old, tc.next)
		if tc.refused != strings.Contains(got, "leave storageClassName unset to use the cluster's default class") || (!tc.refused && got != "") {
			t.Errorf("%s: HomeClaimViolation() = %q, refused want %v", name, got, tc.refused)
		}
	}
}

// A zero or negative size is refused, except where already stored.
func TestHomeClaimViolationRefusesANonPositiveSize(t *testing.T) {
	withSize := func(size string) *WorkspaceTemplateSpec {
		spec := &WorkspaceTemplateSpec{}
		spec.EnsureHomeClaimTemplate().Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)}
		return spec
	}
	for name, tc := range map[string]struct {
		old, next *WorkspaceTemplateSpec // old nil: a create
		refused   bool
	}{
		"create, zero":            {nil, withSize("0"), true},
		"create, negative":        {nil, withSize("-1Gi"), true},
		"create, positive":        {nil, withSize("1Gi"), false},
		"update, zero kept":       {withSize("0"), withSize("0"), false},
		"update, positive to 0":   {withSize("1Gi"), withSize("0"), true},
		"update, zero to a value": {withSize("0"), withSize("1Gi"), false},
	} {
		if got := HomeClaimViolation(tc.old, tc.next); tc.refused != strings.Contains(got, "greater than zero") || (!tc.refused && got != "") {
			t.Errorf("%s: HomeClaimViolation() = %q, refused want %v", name, got, tc.refused)
		}
	}
}

// A PVC only has storage: any other key is a typo, refused by name except
// where already stored in the same list.
func TestHomeClaimViolationRefusesAnUnknownResource(t *testing.T) {
	with := func(requests, limits corev1.ResourceName) *WorkspaceTemplateSpec {
		spec := &WorkspaceTemplateSpec{}
		resources := &spec.EnsureHomeClaimTemplate().Spec.Resources
		resources.Requests = corev1.ResourceList{requests: resource.MustParse("1Gi")}
		resources.Limits = corev1.ResourceList{limits: resource.MustParse("1Gi")}
		return spec
	}
	ok := corev1.ResourceStorage
	for name, tc := range map[string]struct {
		old, next *WorkspaceTemplateSpec // old nil: a create
		refused   string
	}{
		"create, storage":        {nil, with(ok, ok), ""},
		"create, typo request":   {nil, with("torage", ok), `resources.requests: unknown resource "torage"`},
		"create, typo limit":     {nil, with(ok, "cpu"), `resources.limits: unknown resource "cpu"`},
		"update, typo kept":      {with("torage", "cpu"), with("torage", "cpu"), ""},
		"update, typo added":     {with(ok, ok), with("torage", ok), `"torage"`},
		"update, another typo":   {with("torage", ok), with("storag", ok), `"storag"`},
		"update, typo to limits": {with("torage", ok), with(ok, "torage"), `resources.limits`},
	} {
		got := HomeClaimViolation(tc.old, tc.next)
		if (tc.refused == "") != (got == "") || !strings.Contains(got, tc.refused) {
			t.Errorf("%s: HomeClaimViolation() = %q, want %q", name, got, tc.refused)
		}
	}
}

// An empty storage class counts as unset for the immutability rule, like
// an absent one: moving between the two is no change, and pinning a
// class from either is the one allowed edit.
func TestHomeClaimUpdateViolationReadsAnEmptyClassAsUnset(t *testing.T) {
	empty, longhorn := "", "longhorn"
	withClass := func(class *string) *WorkspaceTemplateSpec {
		spec := &WorkspaceTemplateSpec{}
		spec.EnsureHomeClaimTemplate().Spec.StorageClassName = class
		return spec
	}
	for name, tc := range map[string]struct {
		old, next *string
		refused   bool
	}{
		"empty to absent":   {&empty, nil, false},
		"absent to empty":   {nil, &empty, false},
		"empty to empty":    {&empty, &empty, false},
		"empty to pinned":   {&empty, &longhorn, false},
		"absent to pinned":  {nil, &longhorn, false},
		"pinned to empty":   {&longhorn, &empty, true},
		"pinned to absent":  {&longhorn, nil, true},
		"pinned, unchanged": {&longhorn, &longhorn, false},
	} {
		got := HomeClaimUpdateViolation(withClass(tc.old), withClass(tc.next))
		if tc.refused != strings.Contains(got, "storageClassName is immutable") || (!tc.refused && got != "") {
			t.Errorf("%s: HomeClaimUpdateViolation() = %q, refused want %v", name, got, tc.refused)
		}
	}
}

func TestHomeClaimUpdateViolationKeepsAWindowsHome(t *testing.T) {
	off := false
	ephemeral := &WorkspaceTemplateSpec{OS: OSLinux, HomeVolume: &WorkspaceHomeVolume{Enabled: &off}}
	for os, refused := range map[OSType]bool{OSWindows: true, OSLinux: false} {
		got := HomeClaimUpdateViolation(&WorkspaceTemplateSpec{OS: os}, ephemeral)
		if refused != strings.Contains(got, "create a new template") {
			t.Errorf("%s to ephemeral: HomeClaimUpdateViolation() = %q, refused want %v", os, got, refused)
		}
	}
}

// The one waas-agent predicate: on by default on kasmvnc, on declaration
// on vnc, never on a windows template, and never for rdp, which has no
// agent; it serves the sessions of its own entry alone.
func TestAgentEntryAndServes(t *testing.T) {
	off := &ProtocolAgent{Enabled: new(bool)}
	kasm := WorkspaceProtocol{Name: string(ProtocolKasmVNC), Port: 6901}
	vnc := WorkspaceProtocol{Name: "vnc", Port: 5901}
	rdp := WorkspaceProtocol{Name: "rdp", Port: 3389}
	with := func(p WorkspaceProtocol, a *ProtocolAgent) WorkspaceProtocol { p.Agent = a; return p }
	for name, tc := range map[string]struct {
		spec   WorkspaceTemplateSpec
		entry  string
		serves []string
	}{
		"kasmvnc, nothing declared":      {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{kasm}}, "kasmvnc", []string{"kasmvnc"}},
		"kasmvnc turned off":             {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{with(kasm, off)}}, "", nil},
		"vnc, nothing declared":          {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{vnc}}, "", nil},
		"vnc declared, empty block":      {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{with(vnc, &ProtocolAgent{})}}, "vnc", []string{"vnc"}},
		"vnc declared off":               {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{with(vnc, off)}}, "", nil},
		"rdp has no agent":               {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{vnc, with(rdp, &ProtocolAgent{})}}, "", nil},
		"vnc declares next to rdp":       {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{rdp, with(vnc, &ProtocolAgent{})}}, "vnc", []string{"vnc"}},
		"windows never":                  {WorkspaceTemplateSpec{OS: OSWindows, Protocols: []WorkspaceProtocol{rdp, with(vnc, &ProtocolAgent{})}}, "", nil},
		"grandfathered kasmvnc then vnc": {WorkspaceTemplateSpec{OS: OSLinux, Protocols: []WorkspaceProtocol{kasm, vnc}}, "kasmvnc", []string{"kasmvnc"}},
	} {
		got := ""
		if entry := tc.spec.AgentEntry(); entry != nil {
			got = entry.Name
		}
		if got != tc.entry {
			t.Errorf("%s: AgentEntry() = %q, want %q", name, got, tc.entry)
		}
		var serves []string
		for _, p := range []string{"kasmvnc", "vnc", "rdp", "selkies", "ssh"} {
			if tc.spec.AgentServes(p) {
				serves = append(serves, p)
			}
		}
		if !reflect.DeepEqual(serves, tc.serves) {
			t.Errorf("%s: AgentServes = %v, want %v", name, serves, tc.serves)
		}
	}
}
