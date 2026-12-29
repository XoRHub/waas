package controller

import (
	"context"
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"errors"
	"fmt"
	"maps"
	"slices"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/pkg/metakeys"
	"github.com/xorhub/waas/operator/pkg/params"
)

// annotationPodTemplateHash fingerprints the desired pod template so
// drift against the live workload is detectable without a field-by-field
// diff. It hashes the template BEFORE this annotation is added.
const annotationPodTemplateHash = "waas.xorhub.io/pod-template-hash"

// audioPortName names the PulseAudio port on the container and the
// Service — distinct from the protocol names so both can coexist.
const audioPortName = protocol.AudioPortName

func podTemplateFingerprint(tpl corev1.PodTemplateSpec) string {
	raw, _ := json.Marshal(tpl)
	sum := sha256.Sum256(raw)
	return hex.EncodeToString(sum[:])[:16]
}

// podTemplate assembles the desktop pod spec from the template's
// workload passthrough, the workspace's admitted overrides and what the
// template's protocol drivers contribute. The home mount and the
// protocol ports are platform-managed and always present.
func (r *WorkspaceReconciler) podTemplate(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string, protocols workspaceProtocols) corev1.PodTemplateSpec {
	wl := tpl.Spec.Workload
	if wl == nil {
		wl = &waasv1alpha2.WorkspaceWorkload{}
	}
	ov := ws.Spec.Overrides
	if ov == nil {
		ov = &waasv1alpha2.WorkspaceOverrides{}
	}

	resources := tpl.Spec.Resources
	if ws.Spec.Resources != nil {
		resources = *ws.Spec.Resources
	}

	// Multi-arch scheduling: the catalog entry knows which architectures
	// the image is published for; missing catalog entry means no
	// constraint (pre-governance).
	var affinity *corev1.Affinity
	var pullSecrets []corev1.LocalObjectReference
	if img := protocols.catalogImage; img != nil {
		affinity = archAffinity(img.Spec.Architectures)
		// Private registry: the namespace-local copy (or the source
		// itself when unplaced) ensured by ensurePullSecret.
		if img.Spec.ImagePullSecretRef != "" {
			pullSecrets = append(pullSecrets,
				corev1.LocalObjectReference{Name: pullSecretPodName(ws, img.Spec.ImagePullSecretRef)})
		}
	}

	ports := tpl.Spec.DesktopPorts()
	probePort := effectiveProtocol(ws, tpl).Port

	home := corev1.VolumeSource{
		PersistentVolumeClaim: &corev1.PersistentVolumeClaimVolumeSource{ClaimName: pvcName},
	}
	if !tpl.Spec.HomeEnabled() {
		// Enabled false implies a homeVolume block.
		home = corev1.VolumeSource{EmptyDir: tpl.Spec.HomeVolume.EmptyDir.DeepCopy()}
		if home.EmptyDir == nil {
			home.EmptyDir = &corev1.EmptyDirVolumeSource{}
		}
	}
	volumes := append([]corev1.Volume{{Name: waasv1alpha2.HomePodVolumeName, VolumeSource: home}},
		mergeVolumes(wl.Volumes, ov.Volumes)...)
	mounts := append([]corev1.VolumeMount{{
		Name:      waasv1alpha2.HomePodVolumeName,
		MountPath: tpl.Spec.EffectiveHomeMountPath(),
	}}, mergeVolumeMounts(wl.VolumeMounts, ov.VolumeMounts)...)

	securityContext := wl.SecurityContext
	if ov.SecurityContext != nil {
		securityContext = ov.SecurityContext
	}
	podSecurityContext := wl.PodSecurityContext
	if ov.PodSecurityContext != nil {
		podSecurityContext = ov.PodSecurityContext
	}
	labels, annotations := workloadMeta(ws, tpl)

	// The drivers' part, in the contract's order (protocol.BuildInput.Env):
	// the merged env, minus what an enabled driver manages, then each
	// driver's contribution in registry order, the generated password last.
	env := protocol.MergedEnv(ws, tpl)
	in := protocol.BuildInput{
		Workspace:          ws,
		Template:           tpl,
		WorkloadName:       computeName(ws),
		Policy:             protocols.policy,
		Env:                env,
		Mounts:             mounts,
		SecurityContext:    securityContext,
		PodSecurityContext: podSecurityContext,
	}
	if protocols.credential.Generated {
		in.Env = append(slices.Clone(env), protocols.credential.Env(in.WorkloadName))
	}
	var managed []string
	for _, d := range protocols.drivers {
		managed = append(managed, d.ManagedEnv()...)
	}
	// The env merge (protocol.MergedEnv) only replaces the FIRST entry
	// of a given name, so a stored template that lists a managed name
	// twice (legacy data predating the webhook/api-server guard) would
	// keep its second entry instead of the driver's stamp: drop every
	// entry of these names. On a copy, so the template's own env slice
	// (MergedEnv may alias it) is never edited in place: the old code
	// deleted in place, which shifts and zeroes the template's tail and
	// could leave an empty-named env var in a later pod of a legacy
	// template listing a managed name (TestDesktopEnvOrder pins it).
	env = slices.DeleteFunc(slices.Clone(env), func(e corev1.EnvVar) bool {
		// Refused env too: admission is not the only way in (stored
		// objects, webhook off).
		return slices.Contains(managed, e.Name) || slices.ContainsFunc(tpl.Spec.Protocols, func(p waasv1alpha2.WorkspaceProtocol) bool {
			return params.IsRefusedEnv(p.Name, e)
		})
	})
	var sidecars []corev1.Container
	for i, d := range protocols.drivers {
		in.Config = protocols.configs[i]
		c := d.Contribute(in)
		volumes = append(volumes, c.Volumes...)
		mounts = append(mounts, c.Mounts...)
		env = append(env, c.Env...)
		sidecars = append(sidecars, c.Sidecars...)
		if len(c.Annotations) > 0 && annotations == nil {
			annotations = map[string]string{}
		}
		maps.Copy(annotations, c.Annotations)
	}
	if protocols.credential.Generated {
		env = append(env, protocols.credential.Env(in.WorkloadName))
	}
	// The template's own containers, after the drivers'. Template-only:
	// no workspace override reaches them.
	sidecars = append(sidecars, copyContainers(wl.Sidecars)...)

	desktop := corev1.Container{
		Name:            waasv1alpha2.DesktopContainerName,
		Image:           tpl.Spec.Image,
		Env:             env,
		Resources:       resources,
		Ports:           ports,
		SecurityContext: securityContext,
		VolumeMounts:    mounts,
		// TCPSocket for every protocol, the web ones included: an
		// endpoint that serves everything behind Basic auth would 401 an
		// HTTPGet probe and the pod would never turn Ready.
		ReadinessProbe: &corev1.Probe{
			ProbeHandler: corev1.ProbeHandler{
				TCPSocket: &corev1.TCPSocketAction{Port: intstr.FromInt32(probePort)},
			},
			InitialDelaySeconds: 5,
			PeriodSeconds:       5,
		},
		LivenessProbe: &corev1.Probe{
			ProbeHandler: corev1.ProbeHandler{
				TCPSocket: &corev1.TCPSocketAction{Port: intstr.FromInt32(probePort)},
			},
			InitialDelaySeconds: 30,
			PeriodSeconds:       10,
		},
	}
	built := corev1.PodTemplateSpec{
		ObjectMeta: metav1.ObjectMeta{
			Labels:      labels,
			Annotations: annotations,
		},
		Spec: corev1.PodSpec{
			RestartPolicy:    corev1.RestartPolicyAlways,
			Affinity:         affinity,
			ImagePullSecrets: pullSecrets,
			NodeSelector:     mergeStringMap(wl.NodeSelector, ov.NodeSelector),
			Tolerations:      append(append([]corev1.Toleration{}, wl.Tolerations...), ov.Tolerations...),
			// The desktop never talks to the Kubernetes API (the browser
			// talks to the api-server; guacd connects INTO the desktop), so
			// the SA token has no legitimate use in a tenant-controlled,
			// internet-facing pod — never mount it (latent escalation the
			// day a binding lands on the SA).
			AutomountServiceAccountToken: ptr.To(false),
			ServiceAccountName:           wl.ServiceAccountName,
			SecurityContext:              podSecurityContext,
			InitContainers:               copyContainers(wl.InitContainers),
			Containers:                   append([]corev1.Container{desktop}, sidecars...),
			Volumes:                      volumes,
		},
	}
	// Fingerprint of everything above — the drift detector.
	if built.Annotations == nil {
		built.Annotations = map[string]string{}
	}
	built.Annotations[annotationPodTemplateHash] = podTemplateFingerprint(built)
	return built
}

// workloadMeta merges the template's workload metadata and the
// workspace's metadata overrides under the platform labels. The webhook
// already rejected reserved keys; MergeAllowed re-filters here (second
// line) and guarantees operator labels always win.
func workloadMeta(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) (labels, annotations map[string]string) {
	var userLabels, userAnnotations map[string]string
	if wl := tpl.Spec.Workload; wl != nil {
		userLabels, userAnnotations = wl.Labels, wl.Annotations
	}
	if ov := ws.Spec.Overrides; ov != nil {
		userLabels = mergeStringMap(userLabels, ov.Labels)
		userAnnotations = mergeStringMap(userAnnotations, ov.Annotations)
	}
	return metakeys.MergeAllowed(userLabels, workspaceLabels(ws)), metakeys.MergeAllowed(userAnnotations, nil)
}

// effectiveProtocol resolves the workspace's default protocol: the
// creator's choice when it names a declared protocol, else the template
// default.
func effectiveProtocol(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) waasv1alpha2.WorkspaceProtocol {
	if ws.Spec.Overrides != nil && ws.Spec.Overrides.Protocol != "" {
		if p := tpl.Spec.ProtocolNamed(ws.Spec.Overrides.Protocol); p != nil {
			return *p
		}
	}
	return tpl.Spec.DefaultProtocol()
}

// ensureWorkload creates the desktop workload of the kind the template
// asks for and reports readiness.
// ensureWorkload reconciles the desktop workload towards the desired
// replica count (0 when paused, 1 otherwise). It returns whether the
// desktop is ready to serve — always false while paused.
// ensureWorkload returns readiness and whether the live workload has
// DRIFTED from the template (docs/adr/0001: template edits converge at
// scale-up boundaries only, never mid-session — drifted=true means "a
// new shape awaits the next resume"). reloaded=true means the user's
// one-shot reload request (AnnotationReloadRequestedAt) forced that
// boundary NOW: the pending shape was applied and the workload restarts;
// the caller consumes the annotation and emits the event.
func (r *WorkspaceReconciler) ensureWorkload(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string, paused bool, protocols workspaceProtocols) (ready, drifted, reloaded bool, err error) {
	switch tpl.Spec.WorkloadKindOrDefault() {
	case waasv1alpha2.WorkloadPod:
		return r.ensurePod(ctx, ws, tpl, pvcName, paused, protocols)
	case waasv1alpha2.WorkloadStatefulSet:
		return r.ensureStatefulSet(ctx, ws, tpl, pvcName, paused, protocols)
	default:
		return r.ensureDeployment(ctx, ws, tpl, pvcName, paused, protocols)
	}
}

// workloadOutcome is what applying the workload gave.
type workloadOutcome struct {
	ready, drifted bool
	// rejected is the write the API server refused, if any.
	rejected *workloadRejection
	// consumeReload: the one-shot reload request is spent.
	consumeReload bool
	// down is the state to report: false when the pause was refused, the
	// desktop still runs.
	down bool
}

func (o workloadOutcome) refusal() string {
	if o.rejected == nil {
		return ""
	}
	return o.rejected.reason
}

// startRefused: the desktop is wanted up and nothing was started.
func (o workloadOutcome) startRefused() bool {
	return o.refusal() == reasonResumeRefused || o.refusal() == reasonCreateRefused
}

// applyWorkload brings the VM (windows) or the workload (linux) to the
// wanted down-state. A write the API server refused is part of the
// outcome, not an error.
func (r *WorkspaceReconciler) applyWorkload(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string, down bool, protocols workspaceProtocols) (workloadOutcome, error) {
	out := workloadOutcome{down: down}
	var reloaded bool
	var err error
	if tpl.Spec.OS == waasv1alpha2.OSWindows {
		// Windows/KubeVirt path: drift detection deliberately out of
		// scope (unstructured VM spec, path still untested end to end).
		out.ready, err = r.ensureVirtualMachine(ctx, ws, tpl, pvcName, !down)
	} else {
		out.ready, out.drifted, reloaded, err = r.ensureWorkload(ctx, ws, tpl, pvcName, down, protocols)
	}
	if err != nil && !errors.As(err, &out.rejected) {
		return out, err
	}
	// The reload request is ONE-SHOT: consumed when applied, and cleared
	// just as well when there is nothing to apply (no drift, workspace
	// down — the boundary converges anyway, drift out of scope). A stale
	// request must never fire at some later resume. A refused one is
	// consumed too: the refusal stays in the status. Consumed with the
	// status write (reportStatus).
	out.consumeReload = reloadRequested(ws) && (reloaded || down || !out.drifted || out.refusal() != "")
	if reloaded {
		r.recordEvent(ws, corev1.EventTypeNormal, "WorkloadReloaded",
			"manual reload: the desktop restarts now on the up-to-date configuration")
	}
	// The desktop still runs: reported as it is, never as Paused.
	if out.refusal() == reasonPauseRefused {
		out.down = false
	}
	return out, nil
}

// reloadRequested reads the api-server's one-shot manual reload signal.
func reloadRequested(ws *waasv1alpha2.Workspace) bool {
	return ws.Annotations[waasv1alpha2.AnnotationReloadRequestedAt] != ""
}

// desiredReplicas is 0 while paused (scale-to-0), 1 otherwise.
func desiredReplicas(paused bool) int32 {
	if paused {
		return 0
	}
	return 1
}

// workloadRejection is a workload write the API server refused, returned
// as the error of ensureWorkload. An empty reason is no refusal: nothing
// was written and hash names the shape still pending, so the refusal of
// a reload of that same shape stays reported.
type workloadRejection struct {
	reason, hash string
	cause        error
}

const (
	reasonCreateRefused   = "CreateRefused"
	reasonResumeRefused   = "ResumeRefused"
	reasonPauseRefused    = "PauseRefused"
	reasonReloadRefused   = "ReloadRefused"
	reasonTemplateRefused = "TemplateRefused"
	reasonMetaRefused     = "MetadataRefused"
)

var rejectionText = map[string]string{
	reasonCreateRefused:   "creation refused, the desktop was not created",
	reasonResumeRefused:   "resume refused, the desktop was not started",
	reasonPauseRefused:    "pause refused, the desktop is still running",
	reasonReloadRefused:   "reload refused, the desktop keeps running on its previous configuration",
	reasonTemplateRefused: "new configuration refused, the workspace is stopped on its previous one",
	reasonMetaRefused:     "labels and annotations refused, the workload object keeps its previous ones",
}

func (e *workloadRejection) Error() string {
	return fmt.Sprintf("%s %s: %v", rejectionText[e.reason], e.marker(), e.cause)
}

// marker identifies the refused shape inside a condition message.
func (e *workloadRejection) marker() string { return "(configuration " + e.hash + ")" }

func isRefusal(err error) bool {
	return apierrors.IsInvalid(err) || apierrors.IsForbidden(err) || apierrors.IsBadRequest(err)
}

// createWorkload creates the workload object. For a bare Pod every resume
// and every reload is a creation: a refused reload is only known once the
// previous pod is gone.
func (r *WorkspaceReconciler) createWorkload(ctx context.Context, obj client.Object, template corev1.PodTemplateSpec) error {
	err := r.Create(ctx, obj)
	if isRefusal(err) {
		return &workloadRejection{reason: reasonCreateRefused, hash: template.Annotations[annotationPodTemplateHash], cause: err}
	}
	if err != nil && !apierrors.IsAlreadyExists(err) {
		return fmt.Errorf("creating workload %s: %w", obj.GetName(), err)
	}
	return nil
}

// convergeWorkload brings an existing Deployment or StatefulSet (replicas
// and template point into obj) to the desired state: the replica count,
// the pod template at boundaries only (docs/adr/0001), and the object's
// own user labels/annotations on every reconcile. A write the API server
// refuses is returned as a *workloadRejection, with replicas and template
// left as they are on the server.
func (r *WorkspaceReconciler) convergeWorkload(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string, paused bool, protocols workspaceProtocols,
	obj client.Object, replicas **int32, template *corev1.PodTemplateSpec) (drifted, reloaded bool, err error) {
	if err := r.requireOwned(obj, ws); err != nil {
		return false, false, err
	}
	want := desiredReplicas(paused)
	previousReplicas, previous := *replicas, *template
	wasDown := previousReplicas == nil || *previousReplicas == 0
	scaled := previousReplicas == nil || *previousReplicas != want
	*replicas = &want
	// Boundary convergence (docs/adr/0001): template edits reach the pod
	// template only while no session can be killed — scaled to 0 or about
	// to be. Mid-session, drift is REPORTED, never applied. A manual reload
	// is the owner asking for one immediate boundary; Recreate (or the
	// single-replica StatefulSet rolling update) stops the old pod before
	// the new one starts, so no two pods share the RWO home volume.
	desired := r.podTemplate(ws, tpl, pvcName, protocols)
	hash := desired.Annotations[annotationPodTemplateHash]
	applied := template.Annotations[annotationPodTemplateHash] != hash && (wasDown || want == 0 || reloadRequested(ws))
	if applied {
		*template = desired
	}
	var reason string
	var cause error
	if scaled || applied {
		err := r.Update(ctx, obj)
		if applied && isRefusal(err) {
			*template, cause, err = previous, err, nil
			switch {
			case want == 0:
				// A refused pod template must not hold back a pause: the
				// replica count is written alone.
				reason = reasonTemplateRefused
				if scaled {
					err = r.Update(ctx, obj)
				}
			case wasDown:
				// Never start the previous template in place of a refused one.
				reason = reasonResumeRefused
			default:
				// The request is part of the message: each one is its own
				// occurrence, the same one seen twice is not.
				reason = reasonReloadRefused
				cause = fmt.Errorf("requested at %s: %w", ws.Annotations[waasv1alpha2.AnnotationReloadRequestedAt], cause)
			}
		}
		if isRefusal(err) {
			reason, cause, err = reasonPauseRefused, err, nil
			if want != 0 {
				reason = reasonResumeRefused
			}
		}
		if err != nil {
			return false, false, fmt.Errorf("updating workload %s: %w", obj.GetName(), err)
		}
		if reason == reasonPauseRefused || reason == reasonResumeRefused {
			*replicas = previousReplicas
		}
	}
	drifted = template.Annotations[annotationPodTemplateHash] != hash
	reloaded = applied && !drifted && !wasDown && want != 0
	// A separate write, so a refused value blocks nothing above. Not after
	// a refusal: the pod template carries the same values.
	if labels, annotations := workloadMeta(ws, tpl); reason == "" && syncTemplateMeta(obj, labels, annotations) {
		if err := r.Update(ctx, obj); isRefusal(err) {
			reason, cause = reasonMetaRefused, err
		} else if err != nil {
			return false, false, fmt.Errorf("syncing metadata of workload %s: %w", obj.GetName(), err)
		}
	}
	if reason == "" && !drifted {
		return false, reloaded, nil
	}
	return drifted, reloaded, &workloadRejection{reason: reason, hash: hash, cause: cause}
}

func (r *WorkspaceReconciler) ensureDeployment(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string, paused bool, protocols workspaceProtocols) (bool, bool, bool, error) {
	name := computeName(ws)
	want := desiredReplicas(paused)
	existing := &appsv1.Deployment{}
	err := r.Get(ctx, computeKey(ws), existing)
	if err == nil {
		drifted, reloaded, err := r.convergeWorkload(ctx, ws, tpl, pvcName, paused, protocols, existing, &existing.Spec.Replicas, &existing.Spec.Template)
		// Up by the replica count as written: a refused resume is not up, a
		// refused pause still is.
		return existing.Status.ReadyReplicas > 0 && ptr.Deref(existing.Spec.Replicas, 0) > 0 && !reloaded, drifted, reloaded, err
	}
	if !apierrors.IsNotFound(err) {
		return false, false, false, fmt.Errorf("fetching deployment %s: %w", name, err)
	}

	template := r.podTemplate(ws, tpl, pvcName, protocols)
	dep := &appsv1.Deployment{
		ObjectMeta: metav1.ObjectMeta{
			Name:        name,
			Namespace:   computeNamespace(ws),
			Labels:      maps.Clone(template.Labels),
			Annotations: maps.Clone(template.Annotations),
		},
		Spec: appsv1.DeploymentSpec{
			Replicas: &want,
			Selector: &metav1.LabelSelector{MatchLabels: map[string]string{labelWorkspace: ws.Name}},
			// Recreate: the home PVC is RWO, two desktop pods must never
			// overlap during a rollout.
			Strategy: appsv1.DeploymentStrategy{Type: appsv1.RecreateDeploymentStrategyType},
			Template: template,
		},
	}
	// Writes the ledger, so a later removal is honored.
	userLabels, userAnnotations := workloadMeta(ws, tpl)
	syncTemplateMeta(dep, userLabels, userAnnotations)
	if err := r.setOwnerIfLocal(ws, dep); err != nil {
		return false, false, false, fmt.Errorf("setting owner on deployment %s: %w", name, err)
	}
	return false, false, false, r.createWorkload(ctx, dep, template)
}

func (r *WorkspaceReconciler) ensureStatefulSet(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string, paused bool, protocols workspaceProtocols) (bool, bool, bool, error) {
	name := computeName(ws)
	want := desiredReplicas(paused)
	existing := &appsv1.StatefulSet{}
	err := r.Get(ctx, computeKey(ws), existing)
	if err == nil {
		drifted, reloaded, err := r.convergeWorkload(ctx, ws, tpl, pvcName, paused, protocols, existing, &existing.Spec.Replicas, &existing.Spec.Template)
		return existing.Status.ReadyReplicas > 0 && ptr.Deref(existing.Spec.Replicas, 0) > 0 && !reloaded, drifted, reloaded, err
	}
	if !apierrors.IsNotFound(err) {
		return false, false, false, fmt.Errorf("fetching statefulset %s: %w", name, err)
	}

	template := r.podTemplate(ws, tpl, pvcName, protocols)
	sts := &appsv1.StatefulSet{
		ObjectMeta: metav1.ObjectMeta{
			Name:        name,
			Namespace:   computeNamespace(ws),
			Labels:      maps.Clone(template.Labels),
			Annotations: maps.Clone(template.Annotations),
		},
		Spec: appsv1.StatefulSetSpec{
			Replicas:    &want,
			ServiceName: name,
			Selector:    &metav1.LabelSelector{MatchLabels: map[string]string{labelWorkspace: ws.Name}},
			Template:    template,
		},
	}
	// Writes the ledger, so a later removal is honored.
	userLabels, userAnnotations := workloadMeta(ws, tpl)
	syncTemplateMeta(sts, userLabels, userAnnotations)
	if err := r.setOwnerIfLocal(ws, sts); err != nil {
		return false, false, false, fmt.Errorf("setting owner on statefulset %s: %w", name, err)
	}
	return false, false, false, r.createWorkload(ctx, sts, template)
}

// copyContainers deep-copies template containers: the built pod must
// never alias the template's slice. nil for none, so a template without
// any keeps its pod template hash.
func copyContainers(in []corev1.Container) []corev1.Container {
	var out []corev1.Container
	for i := range in {
		out = append(out, *in[i].DeepCopy())
	}
	return out
}

func mergeVolumes(base, over []corev1.Volume) []corev1.Volume {
	if len(over) == 0 {
		return base
	}
	out := append([]corev1.Volume{}, base...)
	for _, o := range over {
		replaced := false
		for i := range out {
			if out[i].Name == o.Name {
				out[i] = o
				replaced = true
				break
			}
		}
		if !replaced {
			out = append(out, o)
		}
	}
	return out
}

// mergeVolumeMounts keeps "same name wins" per volume, not per mount: an
// override naming a volume replaces every template mount of it, and all
// of the override's own mounts are kept. They take the place of the
// first mount they replace, so the order of a stored pod spec holds.
func mergeVolumeMounts(base, over []corev1.VolumeMount) []corev1.VolumeMount {
	if len(over) == 0 {
		return base
	}
	out := make([]corev1.VolumeMount, 0, len(base)+len(over))
	placed := map[string]bool{}
	for _, m := range base {
		if !slices.ContainsFunc(over, func(o corev1.VolumeMount) bool { return o.Name == m.Name }) {
			out = append(out, m)
			continue
		}
		if placed[m.Name] {
			continue
		}
		placed[m.Name] = true
		for _, o := range over {
			if o.Name == m.Name {
				out = append(out, o)
			}
		}
	}
	for _, o := range over {
		if !placed[o.Name] {
			out = append(out, o)
		}
	}
	return out
}

func mergeStringMap(base, over map[string]string) map[string]string {
	if len(base) == 0 && len(over) == 0 {
		return nil
	}
	out := make(map[string]string, len(base)+len(over))
	for k, v := range base {
		out[k] = v
	}
	for k, v := range over {
		out[k] = v
	}
	return out
}
