package controller

// This file owns the Reconcile loop and its setup only. Do NOT add new
// responsibilities here: they live in a dedicated satellite file named
// by responsibility (workload.go, placement.go, workspace_status.go, …).

import (
	"context"
	"errors"
	"fmt"
	"net"
	"slices"
	"time"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/api/meta"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/apis/meta/v1/unstructured"
	"k8s.io/apimachinery/pkg/types"
	"k8s.io/apimachinery/pkg/util/intstr"
	"k8s.io/client-go/tools/record"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/builder"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/controller/controllerutil"
	"sigs.k8s.io/controller-runtime/pkg/handler"
	"sigs.k8s.io/controller-runtime/pkg/predicate"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/kubevirt"
	"github.com/xorhub/waas/operator/internal/metrics"
	"github.com/xorhub/waas/operator/internal/protocol"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/operator/pkg/schedule"
)

const (
	labelManagedBy   = waasv1alpha2.LabelManagedBy
	labelWorkspace   = waasv1alpha2.LabelWorkspace
	labelWorkspaceNS = waasv1alpha2.LabelWorkspaceNamespace
	labelOwner       = waasv1alpha2.LabelOwner
	managerName      = waasv1alpha2.ManagerName

	requeueTransient = 5 * time.Second
	requeueMissing   = 30 * time.Second

	// finalizerTeardown marks workspaces whose workloads live outside the
	// CR's namespace: owner references are illegal across namespaces, so
	// the operator deletes those objects explicitly at workspace deletion.
	finalizerTeardown = "waas.xorhub.io/teardown"
)

// WorkspaceReconciler reconciles a Workspace object into a pod + service +
// home PVC (linux) or a KubeVirt VirtualMachine (windows). It only ever talks
// to the Kubernetes API — never to the platform database.
type WorkspaceReconciler struct {
	client.Client
	// KubeVirtAvailable is detected once at startup. Windows workspaces are
	// normally rejected by the validating webhook when false; the reconciler
	// re-checks so a bypassed webhook still fails loudly instead of silently.
	KubeVirtAvailable bool
	// Recorder emits the audit trail (policy applied/denied, TTL
	// deletions) as Kubernetes Events on the Workspace.
	Recorder record.EventRecorder
	// APIReader reads past the informer cache, for the quota check: a
	// sibling started a moment ago must be counted. Nil means Client.
	APIReader client.Reader
	// Now is the reconciler's clock; nil means time.Now. Injectable so
	// schedule transitions are testable at a chosen instant.
	Now func() time.Time
	// Probe checks that a TCP endpoint accepts connections (the
	// ConnectionReady condition); nil means a short net.Dial. Injectable
	// for tests.
	Probe func(addr string) error
	// PlatformNamespace is where guacd/wwt run (usually the Helm release
	// namespace, which may differ from the namespace holding the CRs).
	// The bootstrap NetworkPolicy of placed namespaces lets it in; empty
	// = assume everything runs beside the CRs.
	PlatformNamespace string
	// DesktopEgress shapes the default-deny egress stamped on the network
	// policy of placed namespaces (WAAS_DESKTOP_EGRESS_* envs; hardened
	// default: enabled, DNS + internet minus cloud IMDS and RFC1918).
	// Only the egress side is configurable — the ingress default-deny is
	// always enforced.
	DesktopEgress DesktopEgressConfig
	// DefaultNamespacePattern is the operator-wide placement pattern
	// (WAAS_DEFAULT_NAMESPACE_PATTERN), applied when a template declares
	// none; empty = the built-in naming.BuiltinNamespacePattern. Only
	// affects NEW workspaces: existing ones carry their frozen
	// spec.targetNamespace.
	DefaultNamespacePattern string
	// DefaultPodSecurity is the platform default of the Pod Security
	// levels (WAAS_POD_SECURITY_*) stamped on namespaces the operator
	// creates, per level a template leaves unset; see
	// policy.EffectivePodSecurity.
	DefaultPodSecurity waasv1alpha2.PodSecuritySpec
	// Agent is the waas-agent's image (WAAS_AGENT_IMAGE env); empty
	// disables it everywhere, and each template configures the rest. Only
	// handed to the protocol drivers (enabledDrivers).
	Agent protocol.AgentConfig
}

func (r *WorkspaceReconciler) now() time.Time {
	if r.Now != nil {
		return r.Now()
	}
	return time.Now()
}

func (r *WorkspaceReconciler) probe(addr string) error {
	if r.Probe != nil {
		return r.Probe(addr)
	}
	conn, err := net.DialTimeout("tcp", addr, 750*time.Millisecond)
	if err == nil {
		conn.Close()
	}
	return err
}

// +kubebuilder:rbac:groups=waas.xorhub.io,resources=workspaces,verbs=get;list;watch;update;patch;delete
// +kubebuilder:rbac:groups=waas.xorhub.io,resources=workspaces/status,verbs=get;update;patch
// +kubebuilder:rbac:groups=waas.xorhub.io,resources=workspacetemplates,verbs=get;list;watch
// +kubebuilder:rbac:groups="",resources=pods,verbs=get;list;watch;create;delete
// +kubebuilder:rbac:groups=apps,resources=deployments;statefulsets,verbs=get;list;watch;create;update;delete
// +kubebuilder:rbac:groups="",resources=services,verbs=get;list;watch;create;update;delete
// +kubebuilder:rbac:groups="",resources=persistentvolumeclaims,verbs=get;list;watch;create;update;delete
// +kubebuilder:rbac:groups="",resources=secrets,verbs=get;list;create;update;delete
// +kubebuilder:rbac:groups="",resources=configmaps,verbs=get;list;create;update;delete
// +kubebuilder:rbac:groups="",resources=events,verbs=create;patch
// +kubebuilder:rbac:groups=kubevirt.io,resources=virtualmachines,verbs=get;list;watch;create;update;delete
// +kubebuilder:rbac:groups="",resources=namespaces,verbs=get;list;watch;create;update;delete
// +kubebuilder:rbac:groups="",resources=resourcequotas,verbs=get;list;watch;create;update;delete
// +kubebuilder:rbac:groups=networking.k8s.io,resources=networkpolicies,verbs=get;list;watch;create;update

// Reconcile drives a Workspace toward its desired state.
func (r *WorkspaceReconciler) Reconcile(ctx context.Context, req ctrl.Request) (ctrl.Result, error) {
	ws := &waasv1alpha2.Workspace{}
	if err := r.Get(ctx, req.NamespacedName, ws); err != nil {
		return ctrl.Result{}, client.IgnoreNotFound(err)
	}
	if !ws.DeletionTimestamp.IsZero() {
		// Same-namespace compute (pod/VM/service) is garbage-collected
		// through owner references. Cross-namespace workloads cannot carry
		// one: the teardown finalizer deletes them explicitly. The home
		// PVC has no owner reference either way: the finalizer applies the
		// user's deletion-time choice — delete it with the workspace
		// (explicit opt-in annotation) or detach it as a retained volume.
		if controllerutil.ContainsFinalizer(ws, finalizerTeardown) {
			if err := r.finalizeHomeVolume(ctx, ws); err != nil {
				r.reportTeardownFailure(ctx, ws, "finalizing home volume", err)
				return ctrl.Result{}, fmt.Errorf("finalizing home volume of %s: %w", ws.Name, err)
			}
			if err := r.teardownPlacement(ctx, ws); err != nil {
				r.reportTeardownFailure(ctx, ws, "tearing down placed objects", err)
				return ctrl.Result{}, fmt.Errorf("tearing down workspace %s: %w", ws.Name, err)
			}
			controllerutil.RemoveFinalizer(ws, finalizerTeardown)
			if err := r.Update(ctx, ws); err != nil {
				return ctrl.Result{}, client.IgnoreNotFound(err)
			}
		}
		return ctrl.Result{}, nil
	}
	// Every workspace carries the teardown finalizer before any compute
	// exists: placed ones because cross-namespace objects would leak, and
	// ALL of them because the home volume's fate (delete vs retain) is
	// decided at deletion time and must go through the finalizer.
	if !controllerutil.ContainsFinalizer(ws, finalizerTeardown) {
		controllerutil.AddFinalizer(ws, finalizerTeardown)
		if err := r.Update(ctx, ws); err != nil {
			return ctrl.Result{}, fmt.Errorf("adding finalizer to workspace %s: %w", ws.Name, err)
		}
	}

	tpl := &waasv1alpha2.WorkspaceTemplate{}
	if err := r.Get(ctx, types.NamespacedName{Namespace: ws.Namespace, Name: ws.Spec.TemplateRef}, tpl); err != nil {
		if apierrors.IsNotFound(err) {
			// GitOps may apply the Workspace before its template: keep
			// retrying instead of failing terminally.
			if err := r.setUnready(ctx, ws, waasv1alpha2.PhasePending, "TemplateNotFound",
				fmt.Sprintf("workspace template %q not found", ws.Spec.TemplateRef)); err != nil {
				return ctrl.Result{}, err
			}
			return ctrl.Result{RequeueAfter: requeueMissing}, nil
		}
		return ctrl.Result{}, fmt.Errorf("fetching template %s: %w", ws.Spec.TemplateRef, err)
	}

	if tpl.Spec.OS == waasv1alpha2.OSWindows && !r.KubeVirtAvailable {
		if err := r.setUnready(ctx, ws, waasv1alpha2.PhaseFailed, "KubeVirtUnavailable",
			"windows workspaces require KubeVirt, which is not installed in this cluster"); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{}, nil
	}

	// Admission requires a protocol, but never re-checks a template
	// stored before it did: nothing can be built from none (port-0
	// probes, a Service without ports), so no object is touched. The
	// template watch re-queues the workspace once one is declared.
	if len(tpl.Spec.Protocols) == 0 {
		if err := r.setUnready(ctx, ws, waasv1alpha2.PhaseFailed, "TemplateInvalid",
			fmt.Sprintf("template %q declares no protocol", tpl.Name)); err != nil {
			return ctrl.Result{}, err
		}
		return ctrl.Result{}, nil
	}

	// Lifecycle TTL first: an expired workspace is deleted whatever its
	// state (paused included — its storage is exactly what TTLs reclaim).
	deleted, lifetimeRequeue, err := r.enforceLifetime(ctx, ws)
	if err != nil {
		return ctrl.Result{}, fmt.Errorf("reconciling workspace %s: %w", ws.Name, err)
	}
	if deleted {
		return ctrl.Result{}, nil
	}

	// The catalog, read once: governance, the pull secret and the pod
	// template judge the same entries.
	catalog := &waasv1alpha2.WorkspaceImageList{}
	catalogErr := r.List(ctx, catalog, client.InNamespace(ws.Namespace))

	// Governance re-check, second line behind the admission webhook (see
	// workspace_governance.go). Only gates the creation of NEW compute:
	// running pods are never torn down by policy (grandfathering).
	hasCompute, started, err := r.computeExists(ctx, ws, tpl)
	if err != nil {
		return ctrl.Result{}, fmt.Errorf("reconciling workspace %s: %w", ws.Name, err)
	}
	if !hasCompute {
		var pol *waasv1alpha2.WorkspacePolicy
		var denial *policy.Denial
		if !ws.Spec.Paused {
			pol, denial = r.evaluateGovernance(ctx, ws, tpl, catalog.Items, catalogErr)
		}
		if denial == nil {
			// The existing target namespace must enforce the template's
			// explicit Pod Security level (shared namespaces keep their
			// first creator's). Paused too: a workspace created paused
			// still gets its 0-replica workload, grandfathered at resume.
			if denial, err = r.checkNamespacePodSecurity(ctx, ws, tpl); err != nil {
				return ctrl.Result{}, fmt.Errorf("reconciling workspace %s: %w", ws.Name, err)
			}
		}
		if denial != nil {
			// Policies, catalog and namespace labels can change.
			return r.refuse(ctx, ws, string(denial.Reason), denial.Message)
		}
		if pol != nil {
			r.recordEvent(ws, corev1.EventTypeNormal, "PolicyApplied",
				fmt.Sprintf("workspace admitted under policy %q for owner %s", pol.Name, ws.Spec.Owner))
		}
	}

	// Past admission nothing is built from a catalog that could not be
	// read: the pod template would lose its pull secret and arch affinity.
	if catalogErr != nil {
		return r.failReconcile(ctx, ws, fmt.Errorf("listing catalog: %w", catalogErr))
	}

	// Placement first: the target namespace (and its bootstrap: Pod
	// Security labels, ResourceQuota, default NetworkPolicy) must exist
	// before anything lands in it.
	if err := r.ensureNamespace(ctx, ws, tpl); err != nil {
		return ctrl.Result{}, fmt.Errorf("reconciling workspace %s: %w", ws.Name, err)
	}

	pvcName, err := r.ensureHomePVC(ctx, ws, tpl)
	if err != nil {
		return r.failReconcile(ctx, ws, err)
	}

	// What the template's protocols need, resolved once for the whole
	// reconcile (workspaceProtocols).
	protocols := r.resolveProtocols(ctx, ws, tpl)
	protocols.catalogImage = policy.FindImage(catalog.Items, tpl.Spec.Image)

	// The generated credential must exist before the workload: its
	// password secretKeyRef references the pod-namespace copy.
	if err := r.ensureCredential(ctx, ws, protocols.credential); err != nil {
		return r.failReconcile(ctx, ws, err)
	}

	// The protocols' config files: the ConfigMap must exist before the
	// workload that mounts it.
	if err := r.ensureProtocolConfig(ctx, ws, protocols); err != nil {
		return r.failReconcile(ctx, ws, err)
	}

	// Private-registry pull credentials, fail-closed: a workspace whose
	// catalog entry references an unresolvable secret must say so instead
	// of crash-looping in ImagePullBackOff.
	if denial, err := r.ensurePullSecret(ctx, ws, tpl, protocols.catalogImage); err != nil {
		return r.failReconcile(ctx, ws, err)
	} else if denial != nil {
		// The secret may arrive via GitOps.
		return r.refuse(ctx, ws, string(denial.Reason), denial.Message)
	}

	// Effective down-state = manual pause OR a scheduled downtime window,
	// resolved by conflict rule B (see pkg/schedule). Down = scale to 0,
	// NOT delete: the workload object and config are kept so resume is a
	// fast scale back to 1. The home volume is retained either way.
	now := r.now()
	decision := schedule.Of(ws, tpl).Resolve(now, ws.Spec.Paused, ws.ManualStateAt())
	down := decision.Down
	// The schedule is about to start a paused workspace (the pause held
	// until this uptime edge, or was never stamped). It holds no slot in
	// the quota, and no admission saw it start: it is admitted here, as a
	// resume is by the webhook. Refused, the pause keeps holding. Judged
	// on the workload, not the reported phase: one that already runs is
	// never stopped by policy.
	var held *policy.Denial
	if !down && ws.Spec.Paused && !started {
		if _, held = r.evaluateGovernance(ctx, ws, tpl, catalog.Items, nil); held != nil {
			down = true
		}
	}
	nextTransition := transitionStatus(decision.NextEdge)
	// Requeue when the next scheduled edge fires so the transition is
	// applied on time.
	var scheduleRequeue time.Duration
	if decision.NextEdge != nil {
		if d := decision.NextEdge.Time.Sub(now); d > 0 {
			scheduleRequeue = d
		}
	}

	// The Service is kept across pause so the in-cluster DNS name stays
	// stable and resume needs no endpoint churn. Before the workload: a
	// workspace whose Service name is taken must not hold compute quota.
	if err := r.ensureService(ctx, ws, tpl, protocols); err != nil {
		return r.failReconcile(ctx, ws, err)
	}

	var ready, drifted, reloaded bool
	if tpl.Spec.OS == waasv1alpha2.OSWindows {
		// Windows/KubeVirt path: drift detection deliberately out of
		// scope (unstructured VM spec, path still untested end to end).
		ready, err = r.ensureVirtualMachine(ctx, ws, tpl, pvcName, !down)
	} else {
		ready, drifted, reloaded, err = r.ensureWorkload(ctx, ws, tpl, pvcName, down, protocols)
	}
	var rejected *workloadRejection
	if err != nil && !errors.As(err, &rejected) {
		return r.failReconcile(ctx, ws, err)
	}
	var refusal string
	if rejected != nil {
		refusal = rejected.reason
	}
	// The reload request is ONE-SHOT: consumed when applied, and cleared
	// just as well when there is nothing to apply (no drift, workspace
	// down — the boundary converges anyway, drift out of scope). A stale
	// request must never fire at some later resume. A refused one is
	// consumed too: the refusal stays in the status. Consumed with the
	// status write (reportStatus).
	consumeReload := reloadRequested(ws) && (reloaded || down || !drifted || refusal != "")
	if reloaded {
		r.recordEvent(ws, corev1.EventTypeNormal, "WorkloadReloaded",
			"manual reload: the desktop restarts now on the up-to-date configuration")
	}
	// The desktop still runs: reported as it is, never as Paused.
	if refusal == reasonPauseRefused {
		down = false
	}
	// Nothing was started or stopped: retried on a slow loop, which covers
	// a cause fixed elsewhere than in the template (webhook, quota).
	startRefused := refusal == reasonResumeRefused || refusal == reasonCreateRefused
	retryRefused := startRefused || refusal == reasonPauseRefused
	// After the workload: the claim goes only once nothing mounts it.
	var homeToDelete string
	if !tpl.Spec.HomeEnabled() {
		if homeToDelete, err = r.dropDisabledHome(ctx, ws); err != nil {
			return ctrl.Result{}, fmt.Errorf("reconciling workspace %s: %w", ws.Name, err)
		}
		if homeToDelete != "" {
			// The claim still exists: the status keeps naming it, so the
			// deletion dialog still offers to keep it.
			pvcName = homeToDelete
			if !ws.HomeDeletionPending() {
				r.recordEvent(ws, corev1.EventTypeWarning, waasv1alpha2.ReasonHomeDeletionPending, homeDeletionMessage(homeToDelete))
			}
		}
	}
	if down {
		phase := waasv1alpha2.PhaseStopped
		condReason, condMsg := "ScheduledDowntime", "workspace is in a scheduled downtime window (scaled to 0); resumes at the next uptime edge"
		if decision.Manual || held != nil {
			phase = waasv1alpha2.PhasePaused
			condReason, condMsg = "Paused", "workspace is paused (scaled to 0); workload object and home volume retained"
			if !tpl.Spec.HomeEnabled() {
				condMsg = "workspace is paused (scaled to 0); workload object retained, no persistent home"
			}
		}
		if held != nil {
			condReason, condMsg = string(held.Reason), "scheduled start refused, the workspace stays paused: "+held.Message
			scheduleRequeue = earliestRequeue(scheduleRequeue, requeueMissing)
			// Once per refusal, not per retry.
			if ready := meta.FindStatusCondition(ws.Status.Conditions, waasv1alpha2.ConditionReady); ready == nil || ready.Reason != condReason {
				r.recordEvent(ws, corev1.EventTypeWarning, condReason, condMsg)
			}
		} else if ws.Status.Phase != phase {
			// Lifecycle milestone on the TRANSITION only — reconciles are
			// frequent, the event stream must not be.
			r.recordEvent(ws, corev1.EventTypeNormal, string(phase), condMsg)
		}
		if err := r.reportStatus(ctx, ws, rejected, consumeReload, func(st *waasv1alpha2.WorkspaceStatus) {
			st.Phase = phase
			st.OS = tpl.Spec.OS
			st.PVCName = pvcName
			st.Address, st.Port, st.Protocol = "", 0, ""
			st.Protocols = nil
			st.NextTransition = nextTransition
			setCondition(st, metav1.ConditionFalse, condReason, condMsg)
			setDriftCondition(st, drifted, homeToDelete)
			setSettingsCondition(st, protocols.ignoredSettings)
		}); err != nil {
			return ctrl.Result{}, err
		}
		// Requeue at the next schedule edge, or on the TTL loop.
		return ctrl.Result{RequeueAfter: earliestRequeue(scheduleRequeue, lifetimeRequeue)}, nil
	}

	phase := waasv1alpha2.PhaseProvisioning
	var failure *workloadFailure
	var provisioningDetail string
	if startRefused {
		phase = waasv1alpha2.PhaseFailed
		failure = &workloadFailure{Reason: rejected.reason, Message: rejected.Error()}
	} else if ready {
		phase = waasv1alpha2.PhaseRunning
	} else if tpl.Spec.OS != waasv1alpha2.OSWindows {
		// Not ready: distinguish "still coming up" from a container error
		// state the user must see (crash loop, bad image, eviction). The
		// KubeVirt path stays binary — virt-launcher pod states don't map.
		failure, provisioningDetail, err = r.detectWorkloadFailure(ctx, ws)
		if err != nil {
			return ctrl.Result{}, fmt.Errorf("reconciling workspace %s: %w", ws.Name, err)
		}
		if failure != nil {
			phase = waasv1alpha2.PhaseFailed
		}
	}
	// Drift milestone on the TRANSITION only: the events panel and the
	// card badge tell the user their workspace will restart with updates
	// at its next resume (docs/adr/0001).
	if drifted && !hasDriftCondition(ws) {
		r.recordEvent(ws, corev1.EventTypeNormal, "TemplateDrifted",
			fmt.Sprintf("desired configuration changed (template %q or workspace overrides): the workspace picks the new shape up at its next resume, or on manual reload", tpl.Name))
	}

	// Lifecycle milestones on transitions: with the events panel these
	// two lines make the CR tell its own story (provisioning started,
	// desktop up), between the admission events and the pods' own.
	if ws.Status.Phase != phase {
		switch phase {
		case waasv1alpha2.PhaseProvisioning:
			r.recordEvent(ws, corev1.EventTypeNormal, "Provisioning",
				fmt.Sprintf("provisioning desktop workload %s/%s", computeNamespace(ws), computeName(ws)))
		case waasv1alpha2.PhaseRunning:
			r.recordEvent(ws, corev1.EventTypeNormal, "Ready",
				fmt.Sprintf("desktop is up (%s protocol on port %d)", effectiveProtocol(ws, tpl).Name, effectiveProtocol(ws, tpl).Port))
		case waasv1alpha2.PhaseFailed:
			if startRefused {
				break // announced with the refusal itself
			}
			r.recordEvent(ws, corev1.EventTypeWarning, failure.Reason, failure.Message)
		}
	}
	// ConnectionReady: pod readiness proves the container runs, not that
	// the desktop server LISTENS. Probe the service endpoint once the
	// workload reports ready; while it lags, requeue on a short loop.
	connReady := false
	var connReason, connMsg string
	def := effectiveProtocol(ws, tpl)
	switch {
	case !ready:
		connReason, connMsg = "DesktopDown", "workload is not ready"
	default:
		addr := fmt.Sprintf("%s.%s.svc.cluster.local:%d", computeName(ws), computeNamespace(ws), def.Port)
		if err := r.probe(addr); err != nil {
			connReason, connMsg = "DesktopNotListening", fmt.Sprintf("%s did not accept a TCP connection: %v", addr, err)
		} else {
			connReady, connReason, connMsg = true, "DesktopListening", fmt.Sprintf("desktop accepts connections on port %d (%s)", def.Port, def.Name)
		}
	}

	// The status closure below has its own protocols.
	ignoredSettings := protocols.ignoredSettings
	if err := r.reportStatus(ctx, ws, rejected, consumeReload, func(st *waasv1alpha2.WorkspaceStatus) {
		st.Phase = phase
		st.OS = tpl.Spec.OS
		st.PVCName = pvcName
		st.Address = fmt.Sprintf("%s.%s.svc.cluster.local", computeName(ws), computeNamespace(ws))
		def := effectiveProtocol(ws, tpl)
		st.Port = def.Port
		st.Protocol = def.Name
		protocols := tpl.Spec.Protocols
		st.Protocols = make([]waasv1alpha2.WorkspaceProtocolStatus, 0, len(protocols))
		for _, p := range protocols {
			st.Protocols = append(st.Protocols, waasv1alpha2.WorkspaceProtocolStatus{
				Name: p.Name, Port: p.Port, Default: p.Name == def.Name,
			})
		}
		st.NextTransition = nextTransition
		switch {
		case ready:
			setCondition(st, metav1.ConditionTrue, "WorkspaceReady", "desktop is up and reachable")
		case failure != nil:
			setCondition(st, metav1.ConditionFalse, failure.Reason, failure.Message)
		case provisioningDetail != "":
			setCondition(st, metav1.ConditionFalse, "Provisioning", "waiting for desktop to become ready: "+provisioningDetail)
		default:
			setCondition(st, metav1.ConditionFalse, "Provisioning", "waiting for desktop to become ready")
		}
		connStatus := metav1.ConditionFalse
		if connReady {
			connStatus = metav1.ConditionTrue
		}
		setTypedCondition(st, waasv1alpha2.ConditionConnectionReady, connStatus, connReason, connMsg)
		setDriftCondition(st, drifted, homeToDelete)
		setSettingsCondition(st, ignoredSettings)
	}); err != nil {
		return ctrl.Result{}, err
	}

	if retryRefused {
		return ctrl.Result{RequeueAfter: earliestRequeue(requeueMissing, scheduleRequeue, lifetimeRequeue)}, nil
	}
	if !ready {
		// Transient state: poll until the pod/VM reports ready.
		return ctrl.Result{RequeueAfter: earliestRequeue(requeueTransient, scheduleRequeue)}, nil
	}
	// Wake up at whichever comes first: the next schedule edge or the TTL.
	// Ready but the desktop server not accepting yet: bounded retry loop
	// until ConnectionReady turns true (rare beyond a few seconds).
	if ready && !connReady {
		return ctrl.Result{RequeueAfter: earliestRequeue(10*time.Second, earliestRequeue(scheduleRequeue, lifetimeRequeue))}, nil
	}
	if rq := earliestRequeue(scheduleRequeue, lifetimeRequeue); rq > 0 {
		return ctrl.Result{RequeueAfter: rq}, nil
	}
	return ctrl.Result{}, nil
}

// clearReloadRequest consumes the one-shot reload annotation. A patch:
// the CR was written earlier in this reconcile, an update of a cached
// read would conflict.
func (r *WorkspaceReconciler) clearReloadRequest(ctx context.Context, ws *waasv1alpha2.Workspace) error {
	base := ws.DeepCopy()
	delete(ws.Annotations, waasv1alpha2.AnnotationReloadRequestedAt)
	if err := r.Patch(ctx, ws, client.MergeFrom(base)); client.IgnoreNotFound(err) != nil {
		return fmt.Errorf("clearing reload annotation on %s: %w", ws.Name, err)
	}
	return nil
}

func transitionStatus(e *schedule.Edge) *waasv1alpha2.ScheduledTransition {
	if e == nil {
		return nil
	}
	return &waasv1alpha2.ScheduledTransition{Time: metav1.NewTime(e.Time), Up: e.Up}
}

// earliestRequeue returns the smallest strictly-positive duration, or 0
// when none is positive (meaning "no timed requeue").
func earliestRequeue(durs ...time.Duration) time.Duration {
	var best time.Duration
	for _, d := range durs {
		if d > 0 && (best == 0 || d < best) {
			best = d
		}
	}
	return best
}

// computeExists reports whether the workspace already has its workload
// (linux) or VM (windows) — i.e. whether capacity was already granted —
// and whether it is started (not scaled to 0, VM running).
// Somebody else's object under its name granted it nothing.
func (r *WorkspaceReconciler) computeExists(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) (exists, started bool, err error) {
	name := computeKey(ws)
	if tpl.Spec.OS == waasv1alpha2.OSWindows {
		vm := &unstructured.Unstructured{}
		vm.SetGroupVersionKind(kubevirt.VirtualMachineGVK)
		err := r.Get(ctx, name, vm)
		if apierrors.IsNotFound(err) {
			return false, false, nil
		}
		exists = err == nil && ownedBy(vm, ws)
		running, _, _ := unstructured.NestedBool(vm.Object, "spec", "running")
		return exists, exists && running, err
	}
	// Any linux workload kind counts: capacity granted under a previous
	// template workload kind must stay grandfathered.
	for _, obj := range []client.Object{&appsv1.Deployment{}, &appsv1.StatefulSet{}, &corev1.Pod{}} {
		err := r.Get(ctx, name, obj)
		if err == nil && ownedBy(obj, ws) {
			started := true
			switch o := obj.(type) {
			case *appsv1.Deployment:
				started = o.Spec.Replicas == nil || *o.Spec.Replicas > 0
			case *appsv1.StatefulSet:
				started = o.Spec.Replicas == nil || *o.Spec.Replicas > 0
			}
			return true, started, nil
		}
		if client.IgnoreNotFound(err) != nil {
			return false, false, err
		}
	}
	return false, false, nil
}

// homePVCName is the workspace's effective home volume: an adopted
// retained volume (spec.homeVolumeName, webhook-vetted) or the derived
// "<workloadName>-home".
func homePVCName(ws *waasv1alpha2.Workspace) string {
	return ws.EffectiveHomeVolumeName()
}

// finalizeHomeVolume applies the deletion-time choice to the home PVC:
// the explicit delete-home annotation deletes it with the workspace;
// otherwise it is DETACHED — marked retained, stamped with provenance,
// still owned by the user and still counted against their storage quota.
func (r *WorkspaceReconciler) finalizeHomeVolume(ctx context.Context, ws *waasv1alpha2.Workspace) error {
	key := types.NamespacedName{Namespace: computeNamespace(ws), Name: homePVCName(ws)}
	pvc := &corev1.PersistentVolumeClaim{}
	if err := r.Get(ctx, key, pvc); err != nil {
		return client.IgnoreNotFound(err)
	}
	// Ownership guard: only touch a PVC that still belongs to THIS
	// workspace. If the name was reused (delete + recreate racing through
	// the finalizer), the volume under that name is the NEW workspace's
	// home — deleting or relabeling it here would destroy someone else's
	// live data.
	if !ownedBy(pvc, ws) {
		return nil
	}
	if ws.Annotations[waasv1alpha2.AnnotationDeleteHome] == "true" {
		if err := r.deletePVC(ctx, pvc); err != nil {
			return fmt.Errorf("deleting home pvc %s: %w", key.Name, err)
		}
		r.recordEvent(ws, corev1.EventTypeNormal, "HomeVolumeDeleted",
			fmt.Sprintf("home volume %q deleted with the workspace (explicit user choice)", key.Name))
		return nil
	}
	if pvc.Labels == nil {
		pvc.Labels = map[string]string{}
	}
	pvc.Labels[waasv1alpha2.LabelRetained] = "true"
	// The per-workspace labels point at a CR about to vanish; provenance
	// moves to annotations, ownership (owner + managed-by) stays.
	delete(pvc.Labels, labelWorkspace)
	delete(pvc.Labels, labelWorkspaceNS)
	if pvc.Annotations == nil {
		pvc.Annotations = map[string]string{}
	}
	origin := ws.Spec.DisplayName
	if origin == "" {
		origin = ws.Name
	}
	pvc.Annotations[waasv1alpha2.AnnotationOriginWorkspace] = origin
	pvc.Annotations[waasv1alpha2.AnnotationRetainedAt] = r.now().UTC().Format(time.RFC3339)
	if err := r.Update(ctx, pvc); err != nil {
		return fmt.Errorf("detaching home pvc %s: %w", key.Name, err)
	}
	r.recordEvent(ws, corev1.EventTypeNormal, "HomeVolumeRetained",
		fmt.Sprintf("home volume %q retained (still counts against the owner's storage quota)", key.Name))
	return nil
}

// deletePVC deletes exactly the claim that was read: one swapped or
// relabeled since (retained, adopted) conflicts and is judged again.
func (r *WorkspaceReconciler) deletePVC(ctx context.Context, pvc *corev1.PersistentVolumeClaim) error {
	return client.IgnoreNotFound(r.Delete(ctx, pvc,
		client.Preconditions{UID: &pvc.UID, ResourceVersion: &pvc.ResourceVersion}))
}

// isLiveHomeOf reports whether pvc is this workspace's own home, not a
// retained volume.
func isLiveHomeOf(pvc *corev1.PersistentVolumeClaim, ws *waasv1alpha2.Workspace) bool {
	return ownedBy(pvc, ws) && pvc.Labels[waasv1alpha2.LabelRetained] != "true"
}

// dropDisabledHome permanently deletes the home PVC of a workspace whose
// template keeps no persistent home, once no workload mounts it (a running
// one only converges at its next boundary, docs/adr/0001). Only this
// workspace's live volume: never a retained one. Returns the volume name
// while the deletion waits.
func (r *WorkspaceReconciler) dropDisabledHome(ctx context.Context, ws *waasv1alpha2.Workspace) (string, error) {
	key := types.NamespacedName{Namespace: computeNamespace(ws), Name: homePVCName(ws)}
	pvc := &corev1.PersistentVolumeClaim{}
	if err := r.Get(ctx, key, pvc); err != nil {
		return "", client.IgnoreNotFound(err)
	}
	if !isLiveHomeOf(pvc, ws) || !pvc.DeletionTimestamp.IsZero() {
		return "", nil
	}
	// Every kind: the template's workload kind may have changed.
	dep, sts, pod := &appsv1.Deployment{}, &appsv1.StatefulSet{}, &corev1.Pod{}
	for _, w := range []struct {
		obj  client.Object
		spec *corev1.PodSpec
	}{{dep, &dep.Spec.Template.Spec}, {sts, &sts.Spec.Template.Spec}, {pod, &pod.Spec}} {
		if err := r.Get(ctx, computeKey(ws), w.obj); err != nil {
			if apierrors.IsNotFound(err) {
				continue
			}
			return "", fmt.Errorf("checking the mounts of home pvc %s: %w", key.Name, err)
		}
		if slices.ContainsFunc(w.spec.Volumes, func(v corev1.Volume) bool {
			return v.PersistentVolumeClaim != nil && v.PersistentVolumeClaim.ClaimName == key.Name
		}) {
			return key.Name, nil
		}
	}
	if err := r.deletePVC(ctx, pvc); err != nil {
		return "", fmt.Errorf("deleting home pvc %s: %w", key.Name, err)
	}
	r.recordEvent(ws, corev1.EventTypeWarning, "HomeVolumeDeleted",
		fmt.Sprintf("home volume %q permanently deleted: the template no longer keeps a persistent home", key.Name))
	return "", nil
}

// reportTeardownFailure makes a failing finalizer VISIBLE: Kubernetes
// Event (Warning) plus a Ready condition on the CR, so a workspace stuck
// in Terminating explains itself in kubectl describe and on the portal
// instead of retrying silently forever. The finalizer is never removed
// automatically — that would trade a visible stuck deletion for a silent
// leak; the message names the manual last resort instead.
func (r *WorkspaceReconciler) reportTeardownFailure(ctx context.Context, ws *waasv1alpha2.Workspace, stage string, err error) {
	msg := fmt.Sprintf("%s failed: %v — deletion is retried with backoff and resumes once the cause is fixed; "+
		"last resort: remove the %s finalizer, then review hack/audit-orphans.sh's report before running it with --clean, "+
		"which deletes everything it lists, a home volume not yet retained included",
		stage, err, finalizerTeardown)
	metrics.TeardownFailures.Inc()
	r.recordEvent(ws, corev1.EventTypeWarning, "TeardownFailed", msg)
	// Best-effort: the CR is going away, a lost status write must not
	// mask the original teardown error.
	_ = r.patchStatus(ctx, ws, func(st *waasv1alpha2.WorkspaceStatus) {
		st.Phase = waasv1alpha2.PhaseTerminating
		setUnreadyCondition(st, "TeardownFailed", msg)
	})
}

// ensureHomePVC creates the user-state volume if missing, or ADOPTS the
// retained volume named by spec.homeVolumeName (relabeled live again).
// Idempotent, and the PVC is deliberately not owned by the Workspace so
// state survives deletion. Returns "" for a template without a persistent
// home.
func (r *WorkspaceReconciler) ensureHomePVC(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) (string, error) {
	if !tpl.Spec.HomeEnabled() {
		return "", nil
	}
	name := homePVCName(ws)
	existing := &corev1.PersistentVolumeClaim{}
	err := r.Get(ctx, types.NamespacedName{Namespace: computeNamespace(ws), Name: name}, existing)
	if err == nil {
		// A terminating PVC (previous same-named workspace deleted WITH
		// its volume, pvc-protection still draining) must never be
		// mounted: wait for the name to free up, then create fresh.
		if !existing.DeletionTimestamp.IsZero() {
			return "", fmt.Errorf("home pvc %s is terminating; waiting for the name to be released", name)
		}
		// Never adopt someone else's volume: in a SHARED namespace two
		// users' display names can collide on the same derived PVC name
		// (the api-server suffixes new names, but defense in depth). A
		// claim without the owner label was not provisioned for anyone
		// here: every home volume has carried it since its creation.
		conflict := &nameConflict{kind: "PersistentVolumeClaim", key: client.ObjectKeyFromObject(existing)}
		if existing.Labels[waasv1alpha2.LabelOwner] != ws.Spec.Owner {
			conflict.advice = fmt.Sprintf("to hand the volume over to this workspace's owner, label it %s=%s; "+
				"otherwise create the workspace under another name", waasv1alpha2.LabelOwner, ws.Spec.Owner)
			return "", conflict
		}
		// Nor the LIVE home of another workspace of the same owner: its
		// deletion would then take the volume with it. Once that
		// workspace is gone (or has retained the volume), it is free.
		if other := workspaceKeyOf(existing); existing.Labels[waasv1alpha2.LabelRetained] != "true" && other.Name != "" && !ownedBy(existing, ws) {
			err := r.Get(ctx, other, &waasv1alpha2.Workspace{})
			if err == nil {
				conflict.advice = fmt.Sprintf("it is the home of workspace %s; delete that workspace keeping its volume first, "+
					"or create this one under another name", other)
				return "", conflict
			}
			if !apierrors.IsNotFound(err) {
				return "", fmt.Errorf("fetching workspace %s of pvc %s: %w", other, name, err)
			}
		}
		// Adoption: a retained volume becoming a live home again sheds its
		// retained marker and regains the per-workspace labels.
		adopted := false
		if existing.Labels[waasv1alpha2.LabelRetained] == "true" || !ownedBy(existing, ws) {
			if existing.Labels == nil {
				existing.Labels = map[string]string{}
			}
			for k, v := range workspaceLabels(ws) {
				existing.Labels[k] = v
			}
			delete(existing.Labels, waasv1alpha2.LabelRetained)
			delete(existing.Annotations, waasv1alpha2.AnnotationRetainedAt)
			adopted = true
		}
		// Template-driven PVC metadata converges IN PLACE: the use case
		// is enabling backup on volumes provisioned long ago. Ownership guard as in
		// finalizeHomeVolume: never mutate another workspace's volume
		// during a delete/recreate race.
		metaChanged := false
		if ownedBy(existing, ws) {
			metaChanged = syncHomeVolumeMeta(existing, tpl)
		}
		if adopted || metaChanged {
			if err := r.Update(ctx, existing); err != nil {
				return "", fmt.Errorf("updating pvc %s: %w", name, err)
			}
		}
		if metaChanged {
			// Auditable "the backup is armed" trail; silent on the steady
			// state where every reconcile finds nothing to change.
			r.recordEvent(ws, corev1.EventTypeNormal, "HomeVolumeMetaSynced",
				fmt.Sprintf("synced template metadata on home volume %q", name))
		}
		// The template's size reaches the volume this workspace was
		// provisioned with: not one it is taking over in this pass (it
		// carried no label of ours when read), and never one attached
		// through spec.homeVolumeName, which is not the template's volume.
		if !adopted && ws.Spec.HomeVolumeName == "" {
			if err := r.expandHomePVC(ctx, ws, tpl, existing); err != nil {
				return "", err
			}
		}
		return name, nil
	}
	if !apierrors.IsNotFound(err) {
		return "", fmt.Errorf("fetching pvc %s: %w", name, err)
	}

	pvc := &corev1.PersistentVolumeClaim{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: computeNamespace(ws),
			Labels:    workspaceLabels(ws),
		},
		// The template's claim as declared (defaults: ReadWriteOnce,
		// 10Gi). Read whole only here, at creation: an existing volume
		// follows its size alone (expandHomePVC).
		Spec: tpl.Spec.HomeClaimSpec(),
	}
	// Same single code path as convergence: stamps the template metadata
	// under the platform labels above (denied domains can't collide) and
	// writes the ledger, exactly as a later template edit would.
	syncHomeVolumeMeta(pvc, tpl)
	if err := r.Create(ctx, pvc); err != nil && !apierrors.IsAlreadyExists(err) {
		return "", fmt.Errorf("creating pvc %s: %w", name, err)
	}
	return name, nil
}

// expandHomePVC grows an existing home PVC to the template's size when
// that size is larger than what the claim requests; it never shrinks
// one. A claim Kubernetes cannot resize yet (not bound) or that already
// holds the capacity is left alone, so the steady state writes nothing:
// once the request is raised, the resize is the storage driver's. Only
// the API server knows whether the storage class allows expansion: its
// refusal (Forbidden or Invalid) is reported as a Warning event and the
// reconcile goes on. It is retried at the next reconcile of the workspace
// (no timer, and PVCs and storage classes are not watched), since the
// cause can be fixed.
func (r *WorkspaceReconciler) expandHomePVC(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvc *corev1.PersistentVolumeClaim) error {
	want := tpl.Spec.HomeClaimSpec().Resources.Requests[corev1.ResourceStorage]
	have := pvc.Spec.Resources.Requests[corev1.ResourceStorage]
	capacity := pvc.Status.Capacity[corev1.ResourceStorage]
	if pvc.Status.Phase != corev1.ClaimBound || want.Cmp(have) <= 0 || want.Cmp(capacity) <= 0 {
		return nil
	}
	if pvc.Spec.Resources.Requests == nil {
		pvc.Spec.Resources.Requests = corev1.ResourceList{}
	}
	pvc.Spec.Resources.Requests[corev1.ResourceStorage] = want
	// Update, not Patch: the stale-cache read that would request (and
	// announce) the same expansion twice is a conflict instead.
	err := r.Update(ctx, pvc)
	switch {
	case err == nil:
		r.recordEvent(ws, corev1.EventTypeNormal, "HomeVolumeExpanded",
			fmt.Sprintf("home volume %q expanded from %s to %s", pvc.Name, have.String(), want.String()))
	case apierrors.IsForbidden(err) || apierrors.IsInvalid(err):
		r.recordEvent(ws, corev1.EventTypeWarning, "HomeVolumeExpansionRefused",
			fmt.Sprintf("home volume %q not expanded to %s: %v", pvc.Name, want.String(), err))
	default:
		return fmt.Errorf("expanding home pvc %s: %w", pvc.Name, err)
	}
	return nil
}

// ensurePod creates a bare desktop pod (workload kind "Pod") if missing and
// reports readiness. Deployment/StatefulSet variants live in workload.go.
func (r *WorkspaceReconciler) ensurePod(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string, paused bool, protocols workspaceProtocols) (bool, bool, bool, error) {
	name := computeName(ws)
	existing := &corev1.Pod{}
	err := r.Get(ctx, computeKey(ws), existing)
	if err == nil {
		if err := r.requireOwned(existing, ws); err != nil {
			return false, false, false, err
		}
		// A bare Pod has no replica count: "scale to 0" means delete it
		// (state lives on the home PVC, so resume recreates it cleanly).
		if paused {
			if delErr := r.Delete(ctx, existing); delErr != nil && !apierrors.IsNotFound(delErr) {
				return false, false, false, fmt.Errorf("pausing pod %s: %w", name, delErr)
			}
			return false, false, false, nil
		}
		// A bare Pod converges by recreation only (docs/adr/0001): a
		// template edit while it runs is REPORTED as drift and applies
		// at the next pause/resume, which rebuilds the pod from scratch.
		desired := r.podTemplate(ws, tpl, pvcName, protocols)
		drifted := existing.Annotations[annotationPodTemplateHash] != desired.Annotations[annotationPodTemplateHash]
		// Manual reload: recreation IS a bare Pod's only boundary — delete
		// now, the workload watch requeues and the next reconcile rebuilds
		// the pod from the up-to-date template.
		if drifted && reloadRequested(ws) {
			if delErr := r.Delete(ctx, existing); delErr != nil && !apierrors.IsNotFound(delErr) {
				return false, false, false, fmt.Errorf("reloading pod %s: %w", name, delErr)
			}
			return false, false, true, nil
		}
		return podReady(existing), drifted, false, nil
	}
	if !apierrors.IsNotFound(err) {
		return false, false, false, fmt.Errorf("fetching pod %s: %w", name, err)
	}
	// Not found + paused: nothing to run, stay down.
	if paused {
		return false, false, false, nil
	}

	template := r.podTemplate(ws, tpl, pvcName, protocols)
	pod := &corev1.Pod{
		ObjectMeta: metav1.ObjectMeta{
			Name:        name,
			Namespace:   computeNamespace(ws),
			Labels:      template.Labels,
			Annotations: template.Annotations,
		},
		Spec: template.Spec,
	}
	if err := r.setOwnerIfLocal(ws, pod); err != nil {
		return false, false, false, fmt.Errorf("setting owner on pod %s: %w", name, err)
	}
	return false, false, false, r.createWorkload(ctx, pod, template)
}

// ensureVirtualMachine creates the KubeVirt VM for a windows workspace and
// reports readiness. Managed as unstructured so the operator has no compile
// -time dependency on KubeVirt (it is optional at runtime).
func (r *WorkspaceReconciler) ensureVirtualMachine(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, pvcName string, running bool) (bool, error) {
	name := computeName(ws)
	existing := &unstructured.Unstructured{}
	existing.SetGroupVersionKind(kubevirt.VirtualMachineGVK)
	err := r.Get(ctx, computeKey(ws), existing)
	if err == nil {
		if err := r.requireOwned(existing, ws); err != nil {
			return false, err
		}
		// Pause/resume a VM by toggling spec.running (keeps the VM object
		// and its disks; KubeVirt stops/starts the virt-launcher pod).
		cur, _, _ := unstructured.NestedBool(existing.Object, "spec", "running")
		if cur != running {
			if err := unstructured.SetNestedField(existing.Object, running, "spec", "running"); err != nil {
				return false, fmt.Errorf("setting running on virtualmachine %s: %w", name, err)
			}
			if err := r.Update(ctx, existing); err != nil {
				return false, fmt.Errorf("scaling virtualmachine %s (running=%t): %w", name, running, err)
			}
		}
		ready, _, _ := unstructured.NestedBool(existing.Object, "status", "ready")
		return ready && running, nil
	}
	if !apierrors.IsNotFound(err) {
		return false, fmt.Errorf("fetching virtualmachine %s: %w", name, err)
	}

	resources := tpl.Spec.Resources
	if ws.Spec.Resources != nil {
		resources = *ws.Spec.Resources
	}
	requests := map[string]any{}
	for res, qty := range resources.Requests {
		requests[string(res)] = qty.String()
	}
	if len(requests) == 0 {
		requests = map[string]any{"memory": "4Gi", "cpu": "2"}
	}

	labels := map[string]any{}
	for k, v := range workspaceLabels(ws) {
		labels[k] = v
	}
	vm := &unstructured.Unstructured{Object: map[string]any{
		"apiVersion": kubevirt.VirtualMachineGVK.GroupVersion().String(),
		"kind":       kubevirt.VirtualMachineGVK.Kind,
		"metadata": map[string]any{
			"name":      name,
			"namespace": computeNamespace(ws),
			"labels":    labels,
		},
		"spec": map[string]any{
			// running toggles start/stop (pause = false); keeps the VM
			// object and disks. Mutually exclusive with runStrategy.
			"running": running,
			"template": map[string]any{
				"metadata": map[string]any{"labels": labels},
				"spec": map[string]any{
					"domain": map[string]any{
						"devices": map[string]any{
							"disks": []any{
								map[string]any{"name": "os", "disk": map[string]any{"bus": "virtio"}},
								map[string]any{"name": "home", "disk": map[string]any{"bus": "virtio"}},
							},
							"interfaces": []any{
								map[string]any{"name": "default", "masquerade": map[string]any{}},
							},
						},
						"resources": map[string]any{"requests": requests},
					},
					"networks": []any{
						map[string]any{"name": "default", "pod": map[string]any{}},
					},
					"volumes": []any{
						map[string]any{"name": "os", "containerDisk": map[string]any{"image": tpl.Spec.Image}},
						map[string]any{"name": "home", "persistentVolumeClaim": map[string]any{"claimName": pvcName}},
					},
				},
			},
		},
	}}
	if err := r.setOwnerIfLocal(ws, vm); err != nil {
		return false, fmt.Errorf("setting owner on virtualmachine %s: %w", name, err)
	}
	if err := r.Create(ctx, vm); err != nil && !apierrors.IsAlreadyExists(err) {
		return false, fmt.Errorf("creating virtualmachine %s: %w", name, err)
	}
	return false, nil
}

// ensureService gives the workspace a stable in-cluster DNS name that guacd
// can dial regardless of pod restarts. For windows, KubeVirt stamps the
// workspace labels from the VM template onto the virt-launcher pod, so the
// same selector matches both cases.
func (r *WorkspaceReconciler) ensureService(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, protocols workspaceProtocols) error {
	name := computeName(ws)
	ports := desiredServicePorts(ws, tpl, protocols.drivers)
	existing := &corev1.Service{}
	err := r.Get(ctx, computeKey(ws), existing)
	if err == nil {
		if err := r.requireOwned(existing, ws); err != nil {
			return err
		}
		// Ports converge on every reconcile: a template gaining a
		// protocol or the audio port after the Service was created must
		// reach existing workspaces without recreating them. Deliberately
		// scoped to Spec.Ports — the rest of the Service follows the
		// create-only/boundary doctrine, see the exception note in
		// docs/adr/0001-template-boundary-convergence.md.
		if servicePortsEqual(existing.Spec.Ports, ports) {
			return nil
		}
		existing.Spec.Ports = ports
		if err := r.Update(ctx, existing); err != nil {
			return fmt.Errorf("updating ports of service %s: %w", name, err)
		}
		return nil
	}
	if !apierrors.IsNotFound(err) {
		return fmt.Errorf("fetching service %s: %w", name, err)
	}

	svc := &corev1.Service{
		ObjectMeta: metav1.ObjectMeta{
			Name:      name,
			Namespace: computeNamespace(ws),
			Labels:    workspaceLabels(ws),
		},
		Spec: corev1.ServiceSpec{
			Type:     corev1.ServiceTypeClusterIP,
			Selector: map[string]string{labelWorkspace: ws.Name},
			Ports:    ports,
		},
	}
	if err := r.setOwnerIfLocal(ws, svc); err != nil {
		return fmt.Errorf("setting owner on service %s: %w", name, err)
	}
	if err := r.Create(ctx, svc); err != nil && !apierrors.IsAlreadyExists(err) {
		return fmt.Errorf("creating service %s: %w", name, err)
	}
	return nil
}

// desiredServicePorts is one ServicePort per declared protocol, plus the
// PulseAudio port when a protocol exposes it and the ports the enabled
// drivers ask for (a sidecar's) — the Service mirrors the container ports
// 1:1.
func desiredServicePorts(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, enabled []protocol.Driver) []corev1.ServicePort {
	protocols := tpl.Spec.Protocols
	ports := make([]corev1.ServicePort, 0, len(protocols)+2)
	for _, p := range protocols {
		ports = append(ports, corev1.ServicePort{
			Name:       p.Name,
			Port:       p.Port,
			TargetPort: intstr.FromInt32(p.Port),
		})
	}
	if tpl.Spec.AudioPortExposed() {
		ports = append(ports, corev1.ServicePort{
			Name:       audioPortName,
			Port:       waasv1alpha2.PulseAudioPort,
			TargetPort: intstr.FromInt32(waasv1alpha2.PulseAudioPort),
		})
	}
	for _, d := range enabled {
		ports = append(ports, d.ServicePorts(ws, tpl)...)
	}
	return ports
}

// servicePortsEqual compares the facets desiredServicePorts sets, mindful
// that the API server defaults Protocol to TCP on live objects — a naive
// DeepEqual against our TCP-implicit desired list would update forever.
func servicePortsEqual(live, desired []corev1.ServicePort) bool {
	if len(live) != len(desired) {
		return false
	}
	for i := range desired {
		if live[i].Name != desired[i].Name ||
			live[i].Port != desired[i].Port ||
			live[i].TargetPort != desired[i].TargetPort ||
			(live[i].Protocol != "" && live[i].Protocol != corev1.ProtocolTCP) {
			return false
		}
	}
	return true
}

func computeName(ws *waasv1alpha2.Workspace) string {
	return ws.EffectiveWorkloadName()
}

// computeNamespace is where the workloads live; the CR itself always
// stays in the platform namespace.
func computeNamespace(ws *waasv1alpha2.Workspace) string {
	return ws.EffectiveTargetNamespace()
}

func computeKey(ws *waasv1alpha2.Workspace) types.NamespacedName {
	return types.NamespacedName{Namespace: computeNamespace(ws), Name: computeName(ws)}
}

func workspaceLabels(ws *waasv1alpha2.Workspace) map[string]string {
	return map[string]string{
		labelManagedBy:   managerName,
		labelWorkspace:   ws.Name,
		labelWorkspaceNS: ws.Namespace,
		labelOwner:       ws.Spec.Owner,
	}
}

// ownedBy reports whether obj is this workspace's own. The workspace's
// objects are found by NAME, and a name proves nothing: in a shared
// namespace, or beside the CR, it can be anybody's. Only the labels the
// operator stamps at creation do. An object without the CR-namespace
// label is a legacy one, which always sits beside its CR.
func ownedBy(obj client.Object, ws *waasv1alpha2.Workspace) bool {
	return workspaceKeyOf(obj) == client.ObjectKeyFromObject(ws)
}

// workspaceKeyOf reads the Workspace an object is labeled for (empty
// name: none).
func workspaceKeyOf(obj client.Object) types.NamespacedName {
	return waasv1alpha2.WorkspaceKeyOf(obj)
}

// reasonNameConflict is the Ready=False reason of a workspace whose
// compute name is held by an object that is not its own.
const reasonNameConflict = "NameConflict"

// nameConflict refuses to write an object found under the workspace's
// name that is not the workspace's own (see ownedBy).
type nameConflict struct {
	kind string
	key  client.ObjectKey
	// advice is the way out, when it is not the default one.
	advice string
}

func (e *nameConflict) Error() string {
	advice := e.advice
	if advice == "" {
		advice = "delete this workspace and create it under another name, or remove that object"
	}
	return fmt.Sprintf("%s %s already exists and does not belong to this workspace: it is left untouched; %s", e.kind, e.key, advice)
}

// requireOwned is the guard before any update or delete of an object
// fetched by name.
func (r *WorkspaceReconciler) requireOwned(obj client.Object, ws *waasv1alpha2.Workspace) error {
	if ownedBy(obj, ws) {
		return nil
	}
	kind := "object"
	if gvk, err := r.GroupVersionKindFor(obj); err == nil {
		kind = gvk.Kind
	}
	return &nameConflict{kind: kind, key: client.ObjectKeyFromObject(obj)}
}

// failReconcile ends a reconcile on err. A name conflict is not retried
// with backoff: nothing changes until someone acts, so the workspace says
// why it is Failed and comes back on the slow loop.
func (r *WorkspaceReconciler) failReconcile(ctx context.Context, ws *waasv1alpha2.Workspace, err error) (ctrl.Result, error) {
	var conflict *nameConflict
	if !errors.As(err, &conflict) {
		return ctrl.Result{}, fmt.Errorf("reconciling workspace %s: %w", ws.Name, err)
	}
	return r.refuse(ctx, ws, reasonNameConflict, conflict.Error())
}

// refuse reports a reconcile that stops on a cause someone must fix
// (denial, name conflict): Warning event, PhaseFailed with the reason,
// and a retry on the slow loop.
func (r *WorkspaceReconciler) refuse(ctx context.Context, ws *waasv1alpha2.Workspace, reason, message string) (ctrl.Result, error) {
	r.recordEvent(ws, corev1.EventTypeWarning, reason, message)
	if err := r.setUnready(ctx, ws, waasv1alpha2.PhaseFailed, reason, message); err != nil {
		return ctrl.Result{}, err
	}
	return ctrl.Result{RequeueAfter: requeueMissing}, nil
}

// setOwnerIfLocal puts the usual controller reference on obj — unless the
// workload is placed in another namespace, where owner references are
// illegal; the teardown finalizer covers deletion there instead.
func (r *WorkspaceReconciler) setOwnerIfLocal(ws *waasv1alpha2.Workspace, obj client.Object) error {
	if obj.GetNamespace() != ws.Namespace {
		return nil
	}
	return controllerutil.SetControllerReference(ws, obj, r.Scheme())
}

func podReady(pod *corev1.Pod) bool {
	if pod.Status.Phase != corev1.PodRunning {
		return false
	}
	for _, cond := range pod.Status.Conditions {
		if cond.Type == corev1.PodReady {
			return cond.Status == corev1.ConditionTrue
		}
	}
	return false
}

// SetupWithManager wires the controller. The Workspace predicate fires on
// spec changes (generation) OR annotation changes — a manual resume of a
// cron-Stopped workspace only touches the manual-state-at annotation
// (spec.paused is already false), and filtering it out would leave the
// workspace down until the next scheduled edge. Status-only updates stay
// filtered. Workloads are mapped back to their Workspace through the
// platform labels rather than Owns(): placed workloads live in another
// namespace and cannot carry an owner reference (the labels cover the
// legacy same-namespace objects too). Templates are watched too: drift
// (docs/adr/0001) must be DETECTED when the template is edited — a
// running workspace has no timed requeue, so without this watch the
// TemplateDrifted condition (and the portal badge) would wait for some
// unrelated event instead of appearing right away.
func (r *WorkspaceReconciler) SetupWithManager(mgr ctrl.Manager) error {
	mapFn := handler.EnqueueRequestsFromMapFunc(r.mapObjectToWorkspace)
	wsPredicate := predicate.Or[client.Object](
		predicate.GenerationChangedPredicate{},
		predicate.AnnotationChangedPredicate{},
	)
	return ctrl.NewControllerManagedBy(mgr).
		For(&waasv1alpha2.Workspace{}, builder.WithPredicates(wsPredicate)).
		Watches(&corev1.Pod{}, mapFn).
		Watches(&appsv1.Deployment{}, mapFn).
		Watches(&appsv1.StatefulSet{}, mapFn).
		Watches(&corev1.Service{}, mapFn).
		// Spec edits only (generation): status/metadata churn on a
		// template must not re-reconcile its whole fleet.
		Watches(&waasv1alpha2.WorkspaceTemplate{},
			handler.EnqueueRequestsFromMapFunc(r.mapTemplateToWorkspaces),
			builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		// Catalog entries feed the pod template too (arch affinity, pull
		// secret): an edit must re-evaluate drift as well. Which templates
		// an entry governs is a catalog-GLOBAL question (exact match, else
		// best registry-prefix across all entries — adding or removing one
		// can change another entry's matches), so any catalog spec change
		// re-enqueues the namespace's whole fleet: catalog edits are rare
		// admin operations and an in-sync reconcile is a cheap no-op.
		Watches(&waasv1alpha2.WorkspaceImage{},
			handler.EnqueueRequestsFromMapFunc(r.mapNamespaceToWorkspaces),
			builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		// Policies feed the protocol drivers (ownerPolicy: clipboard DLP,
		// watermark, printer toggle): same reasoning as the catalog — which policy
		// wins for an owner is a namespace-global question (highest
		// priority among all matches), so any policy spec change
		// re-enqueues the fleet; otherwise an edit would only land on
		// some unrelated reconcile.
		Watches(&waasv1alpha2.WorkspacePolicy{},
			handler.EnqueueRequestsFromMapFunc(r.mapNamespaceToWorkspaces),
			builder.WithPredicates(predicate.GenerationChangedPredicate{})).
		Named("workspace").
		Complete(r)
}

// mapTemplateToWorkspaces enqueues every workspace stamped from the
// edited template (same namespace, spec.templateRef match): each one
// re-evaluates its drift fingerprint against the new shape. Also covers
// the GitOps ordering case — a template applied AFTER its workspaces
// unblocks them immediately instead of on the retry loop.
func (r *WorkspaceReconciler) mapTemplateToWorkspaces(ctx context.Context, obj client.Object) []ctrl.Request {
	list := &waasv1alpha2.WorkspaceList{}
	if err := r.List(ctx, list, client.InNamespace(obj.GetNamespace())); err != nil {
		return nil
	}
	var reqs []ctrl.Request
	for i := range list.Items {
		if list.Items[i].Spec.TemplateRef == obj.GetName() {
			reqs = append(reqs, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(&list.Items[i])})
		}
	}
	return reqs
}

// mapNamespaceToWorkspaces enqueues the namespace's whole fleet on a
// catalog or policy edit — see the Watches comments: best-prefix /
// highest-priority resolution makes the affected set non-local to the
// edited object, and over-enqueueing only costs no-op reconciles on rare
// admin operations.
func (r *WorkspaceReconciler) mapNamespaceToWorkspaces(ctx context.Context, obj client.Object) []ctrl.Request {
	list := &waasv1alpha2.WorkspaceList{}
	if err := r.List(ctx, list, client.InNamespace(obj.GetNamespace())); err != nil {
		return nil
	}
	reqs := make([]ctrl.Request, 0, len(list.Items))
	for i := range list.Items {
		reqs = append(reqs, ctrl.Request{NamespacedName: client.ObjectKeyFromObject(&list.Items[i])})
	}
	return reqs
}

// mapObjectToWorkspace resolves the Workspace behind a watched workload:
// the CR name comes from the workspace label, the CR namespace from the
// workspace-namespace label (falling back to the object's own namespace
// for legacy objects, which always sit beside their CR).
func (r *WorkspaceReconciler) mapObjectToWorkspace(_ context.Context, obj client.Object) []ctrl.Request {
	key := workspaceKeyOf(obj)
	if obj.GetLabels()[labelManagedBy] != managerName || key.Name == "" {
		return nil
	}
	return []ctrl.Request{{NamespacedName: key}}
}
