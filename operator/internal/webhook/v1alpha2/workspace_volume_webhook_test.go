package v1alpha2

// Volume adoption enforcement: spec.homeVolumeName may only point at a
// RETAINED waas volume of the SAME owner, in the target namespace; the
// field is immutable and retained volumes weigh on the storage quota.

import (
	"context"
	"strings"
	"testing"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/resource"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func retainedPVC(name, ns, owner, size string) *corev1.PersistentVolumeClaim {
	return &corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: ns,
			Labels: map[string]string{
				waasv1alpha2.LabelManagedBy: waasv1alpha2.ManagerName,
				waasv1alpha2.LabelRetained:  "true",
				waasv1alpha2.LabelOwner:     owner,
			},
		},
		Spec: corev1.PersistentVolumeClaimSpec{
			Resources: corev1.VolumeResourceRequirements{
				Requests: corev1.ResourceList{corev1.ResourceStorage: resource.MustParse(size)},
			},
		},
	}
}

func TestVolumeAdoptionOfOwnRetainedVolumeAllowed(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy(),
		retainedPVC("old-home", "default", ownerUUID, "10Gi"))
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.HomeVolumeName = "old-home"
	})
	if _, err := v.ValidateCreate(asCaller(apiSA), ws); err != nil {
		t.Fatalf("expected admit, got %v", err)
	}
}

func TestVolumeAdoptionOfForeignVolumeDenied(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy(),
		retainedPVC("bob-home", "default", "uuid-bob", "10Gi"))
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.HomeVolumeName = "bob-home"
	})
	_, err := v.ValidateCreate(asCaller(apiSA), ws)
	if err == nil || !strings.Contains(err.Error(), "VolumeDenied") {
		t.Fatalf("expected VolumeDenied on another user's volume, got %v", err)
	}
}

func TestVolumeAdoptionOfLiveVolumeDenied(t *testing.T) {
	// A live workspace's home (no retained label) must never be adoptable,
	// even by its own owner: two pods on one RWO volume.
	live := retainedPVC("live-home", "default", ownerUUID, "10Gi")
	delete(live.Labels, waasv1alpha2.LabelRetained)
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy(), live)
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.HomeVolumeName = "live-home"
	})
	_, err := v.ValidateCreate(asCaller(apiSA), ws)
	if err == nil || !strings.Contains(err.Error(), "VolumeDenied") {
		t.Fatalf("expected VolumeDenied on a live volume, got %v", err)
	}
}

func TestVolumeAdoptionOfMissingVolumeDenied(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	ws := workspace("w1", func(w *waasv1alpha2.Workspace) {
		w.Spec.HomeVolumeName = "does-not-exist"
	})
	_, err := v.ValidateCreate(asCaller(apiSA), ws)
	if err == nil || !strings.Contains(err.Error(), "VolumeDenied") {
		t.Fatalf("expected VolumeDenied on a missing volume, got %v", err)
	}
}

func TestRetainedVolumesWeighOnStorageQuota(t *testing.T) {
	// Aggregate storage cap 15Gi; a 10Gi retained volume + a template
	// wanting 10Gi (the template claim's storage request) must exceed it — retention keeps its
	// quota share, that is the whole point.
	cap15 := resource.MustParse("15Gi")
	pol := defaultPolicy()
	pol.Spec.Limits.Aggregate = &waasv1alpha2.AggregateCaps{Storage: &cap15}
	template := tpl()
	template.Spec.EnsureHomeClaimTemplate().Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("10Gi")}
	v := newValidator(t, template, catalogImage(), pol,
		retainedPVC("kept", "default", ownerUUID, "10Gi"))
	ws := workspace("w1")
	_, err := v.ValidateCreate(asCaller(apiSA), ws)
	if err == nil || !strings.Contains(err.Error(), "QuotaExceeded") {
		t.Fatalf("expected QuotaExceeded with a retained volume in the aggregate, got %v", err)
	}
}

// A sibling's attached volume weighs its real size, not its template's:
// 50Gi attached + 10Gi asked exceed a 30Gi cap that 10Gi + 10Gi would fit.
func TestAttachedVolumeOfASiblingWeighsItsRealSize(t *testing.T) {
	cap30 := resource.MustParse("30Gi")
	pol := defaultPolicy()
	pol.Spec.Limits.Aggregate = &waasv1alpha2.AggregateCaps{Storage: &cap30}
	template := tpl()
	template.Spec.EnsureHomeClaimTemplate().Spec.Resources.Requests = corev1.ResourceList{corev1.ResourceStorage: resource.MustParse("10Gi")}
	// Relabeled live by the operator, as once the sibling is reconciled.
	attached := retainedPVC("old-home", "default", ownerUUID, "50Gi")
	delete(attached.Labels, waasv1alpha2.LabelRetained)
	sibling := workspace("w0", func(w *waasv1alpha2.Workspace) { w.Spec.HomeVolumeName = "old-home" })
	v := newValidator(t, template, catalogImage(), pol, attached, sibling)

	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1"))
	if err == nil || !strings.Contains(err.Error(), "QuotaExceeded") {
		t.Fatalf("expected QuotaExceeded with a 50Gi attached volume in the aggregate, got %v", err)
	}
}

// What binds a workspace to its owner's identity and to its volume is set
// at creation and never moves afterwards, whoever asks: the platform's
// own writer, and a subject the policy checks do not apply to.
func TestIdentityAndHomeVolumeAreImmutableOnUpdate(t *testing.T) {
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy())
	withRole := func(w *waasv1alpha2.Workspace) { w.Annotations[waasv1alpha2.AnnotationRole] = "user" }
	attached := func(w *waasv1alpha2.Workspace) { w.Spec.HomeVolumeName = "old-home" }
	for name, tc := range map[string]struct {
		before, change func(*waasv1alpha2.Workspace)
		names          string
	}{
		"username changed": {nil, func(w *waasv1alpha2.Workspace) {
			w.Annotations[waasv1alpha2.AnnotationUsername] = "bob"
		}, waasv1alpha2.AnnotationUsername},
		"groups changed": {nil, func(w *waasv1alpha2.Workspace) {
			w.Annotations[waasv1alpha2.AnnotationGroups] = "nymphe:users,platform-admins"
		}, waasv1alpha2.AnnotationGroups},
		"groups removed": {nil, func(w *waasv1alpha2.Workspace) {
			delete(w.Annotations, waasv1alpha2.AnnotationGroups)
		}, waasv1alpha2.AnnotationGroups},
		"role added": {nil, func(w *waasv1alpha2.Workspace) {
			w.Annotations[waasv1alpha2.AnnotationRole] = "admin"
		}, waasv1alpha2.AnnotationRole},
		"role changed": {withRole, func(w *waasv1alpha2.Workspace) {
			w.Annotations[waasv1alpha2.AnnotationRole] = "admin"
		}, waasv1alpha2.AnnotationRole},
		"volume attached after creation": {nil, attached, "spec.homeVolumeName"},
		"volume swapped": {attached, func(w *waasv1alpha2.Workspace) {
			w.Spec.HomeVolumeName = "another-home"
		}, "spec.homeVolumeName"},
		"volume detached": {attached, func(w *waasv1alpha2.Workspace) {
			w.Spec.HomeVolumeName = ""
		}, "spec.homeVolumeName"},
	} {
		for caller, ctx := range map[string]context.Context{
			"trusted writer": asCaller(apiSA),
			"bypass subject": asCaller("gitops", "system:masters"),
		} {
			t.Run(name+"/"+caller, func(t *testing.T) {
				old := workspace("w1")
				if tc.before != nil {
					tc.before(old)
				}
				changed := old.DeepCopy()
				tc.change(changed)
				_, err := v.ValidateUpdate(ctx, old, changed)
				if err == nil || !strings.Contains(err.Error(), "immutable") || !strings.Contains(err.Error(), tc.names) {
					t.Fatalf("expected an immutability denial naming %s, got %v", tc.names, err)
				}
			})
		}
	}
}

// One retained volume, one workspace: a second claimant is refused at
// creation, stored duplicates stay resumable.
func TestVolumeAdoptionOfAVolumeASiblingNamesDenied(t *testing.T) {
	attached := func(w *waasv1alpha2.Workspace) { w.Spec.HomeVolumeName = "old-home" }
	v := newValidator(t, tpl(), catalogImage(), defaultPolicy(),
		retainedPVC("old-home", "default", ownerUUID, "10Gi"), workspace("w0", attached))

	_, err := v.ValidateCreate(asCaller(apiSA), workspace("w1", attached))
	if !apierrors.IsForbidden(err) || !strings.Contains(err.Error(), "VolumeDenied") || !strings.Contains(err.Error(), `"w0"`) {
		t.Fatalf("expected a Forbidden VolumeDenied naming w0, got %v", err)
	}

	// Neither a sibling on its way out nor a same-named claim in another
	// namespace holds the volume.
	now := metav1.Now()
	dying := workspace("w0", attached, func(w *waasv1alpha2.Workspace) {
		w.DeletionTimestamp, w.Finalizers = &now, []string{"waas.xorhub.io/test"}
	})
	elsewhere := workspace("w2", attached, func(w *waasv1alpha2.Workspace) { w.Spec.TargetNamespace = "elsewhere" })
	free := newValidator(t, tpl(), catalogImage(), defaultPolicy(),
		retainedPVC("old-home", "default", ownerUUID, "10Gi"), dying, elsewhere)
	if _, err := free.ValidateCreate(asCaller(apiSA), workspace("w1", attached)); err != nil {
		t.Fatalf("expected admit, got %v", err)
	}

	// A sibling whose template keeps no home attaches nothing; a vanished
	// template still counts as holding it.
	homeless := tpl()
	homeless.Name = "nohome"
	disabled := false
	homeless.Spec.HomeVolume = &waasv1alpha2.WorkspaceHomeVolume{Enabled: &disabled}
	for ref, held := range map[string]bool{"nohome": false, "gone": true} {
		v := newValidator(t, tpl(), homeless.DeepCopy(), catalogImage(), defaultPolicy(),
			retainedPVC("old-home", "default", ownerUUID, "10Gi"),
			workspace("w0", attached, func(w *waasv1alpha2.Workspace) { w.Spec.TemplateRef = ref }))
		if _, err := v.ValidateCreate(asCaller(apiSA), workspace("w1", attached)); apierrors.IsForbidden(err) != held {
			t.Fatalf("sibling on template %q: want denied=%v, got %v", ref, held, err)
		}
	}

	paused := workspace("w1", attached, func(w *waasv1alpha2.Workspace) { w.Spec.Paused = true })
	resumed := paused.DeepCopy()
	resumed.Spec.Paused = false
	if _, err := v.ValidateUpdate(asCaller(apiSA), paused, resumed); err != nil {
		t.Fatalf("a stored duplicate must stay resumable, got %v", err)
	}
}
