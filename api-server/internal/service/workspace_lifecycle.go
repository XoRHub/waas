package service

// Lifecycle: this file owns the state-changing actions on an existing
// workspace — pause/resume, runtime override updates and the one-shot
// reload — everything that edits the CR after creation without
// deleting it.

import (
	"context"
	"fmt"
	"maps"
	"reflect"
	"slices"
	"strings"
	"time"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/api/equality"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/client-go/util/retry"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/policy"
	"github.com/xorhub/waas/operator/pkg/schedule"
	"github.com/xorhub/waas/shared/auth"
)

// updateWithConflictRetry runs one fetch → mutate → Update cycle under
// retry.RetryOnConflict (DefaultRetry): the operator's reconciler
// status-patches the same CR while it converges, so a single Update can
// lose the resourceVersion race and come back 409 on a perfectly valid
// request. The re-fetch lives inside the loop — retrying an Update with
// the stale object can never succeed — which is why mutate must be safe
// to re-run against a freshly fetched object. A conflict that outlives
// every attempt maps to a client-facing 409 ("send it again"), never
// the opaque 500 the raw error would otherwise become. A webhook denial
// comes back as an audited 403 (refused).
func (s *WorkspaceService) updateWithConflictRetry(ctx context.Context, actor Actor, id string,
	mutate func(*waasv1alpha2.Workspace) error) (*waasv1alpha2.Workspace, error) {
	ws, err := retryUpdate(ctx, s.kube, "workspace", func() (*waasv1alpha2.Workspace, error) {
		return s.fetchByID(ctx, actor, id)
	}, mutate)
	if err != nil {
		return nil, s.refused(ctx, actor, id, err)
	}
	return ws, nil
}

// retryUpdate is that cycle for any object: fetch is its re-fetch, kind
// names it in the errors.
func retryUpdate[T client.Object](ctx context.Context, kube client.Client, kind string,
	fetch func() (T, error), mutate func(T) error) (T, error) {
	var obj, zero T
	err := retry.RetryOnConflict(retry.DefaultRetry, func() error {
		var err error
		obj, err = fetch()
		if err != nil {
			return err
		}
		if err := mutate(obj); err != nil {
			return err
		}
		if err := kube.Update(ctx, obj); err != nil {
			return fmt.Errorf("updating %s %s: %w", kind, obj.GetName(), err)
		}
		return nil
	})
	if apierrors.IsConflict(err) {
		return zero, apierror.Conflict(kind + " was modified concurrently; retry the request")
	}
	// Deleted between the fetch and the Update.
	if apierrors.IsNotFound(err) {
		return zero, apierror.NotFound(kind + " not found")
	}
	if err != nil {
		return zero, err
	}
	return obj, nil
}

// versionOf is the version a model carries of its CR.
func versionOf(obj client.Object) model.ObjectVersion {
	return model.ObjectVersion{UID: string(obj.GetUID()), Generation: obj.GetGeneration()}
}

// checkVersion refuses to write over obj when it is no longer the one the
// caller read. To run in the mutate of retryUpdate: on each fetched copy,
// whose resourceVersion then guards the write itself.
func checkVersion(obj client.Object, read model.ObjectVersion) error {
	now := versionOf(obj)
	if (read.UID != "" && read.UID != now.UID) || (read.Generation != 0 && read.Generation != now.Generation) {
		return apierror.Conflict(fmt.Sprintf("%q was changed since it was read; read it again before saving", obj.GetName()))
	}
	return nil
}

// setPaused sets spec.paused and stamps the time, so the schedule
// evaluator can apply conflict rule B (a pause/resume wins until the next
// opposite scheduled edge). Without the stamp a schedule ignores the
// pause during its uptime window.
func setPaused(ws *waasv1alpha2.Workspace, paused bool) {
	ws.Spec.Paused = paused
	if ws.Annotations == nil {
		ws.Annotations = map[string]string{}
	}
	ws.Annotations[waasv1alpha2.AnnotationManualStateAt] = time.Now().UTC().Format(time.RFC3339)
}

// pauseHolds reports whether the workspace is paused for real. spec.paused
// is an intent: a schedule starts the workspace again at its next uptime
// edge without clearing it. It holds while it wins over the schedule, or
// while the operator reports nothing started (a refused scheduled start).
func pauseHolds(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, now time.Time) bool {
	return ws.Spec.Paused && (!ws.HoldsCompute() || schedule.Of(ws, tpl).Resolve(now, true, ws.ManualStateAt()).Down)
}

// SetPaused pauses or resumes a workspace.
func (s *WorkspaceService) SetPaused(ctx context.Context, actor Actor, id string, paused bool) (*model.Workspace, error) {
	ws, err := s.updateWithConflictRetry(ctx, actor, id, func(ws *waasv1alpha2.Workspace) error {
		setPaused(ws, paused)
		return nil
	})
	if err != nil {
		return nil, err
	}
	action := "workspace.resumed"
	if paused {
		action = "workspace.paused"
	}
	s.audit.Record(ctx, actor, action, "workspace", id, "name="+ws.Name)
	m := s.view(ctx, ws, s.templateOf(ctx, ws))
	return &m, nil
}

// UpdateOverridesInput is the runtime-reconfiguration payload of
// PATCH /workspaces/{id}/overrides. Pointer fields distinguish "leave
// alone" (absent) from "replace with this value" (present): a provided
// field REPLACES the stored override wholesale — an empty list/map
// clears it — consistent with the "presence = override" semantics of
// the spec (see operator/pkg/policy/overrides.go).
type UpdateOverridesInput struct {
	Env          *[]corev1.EnvVar     `json:"env,omitempty"`
	NodeSelector *map[string]string   `json:"nodeSelector,omitempty"`
	Tolerations  *[]corev1.Toleration `json:"tolerations,omitempty"`
	// Resources is the user-chosen sizing ({"cpu","memory"} quantities);
	// an empty map reverts to the template sizing.
	Resources *map[string]string `json:"resources,omitempty"`
	// Labels/Annotations are the workload-metadata override (the
	// "metadata" right): merged under the template's workload metadata by
	// the operator, reserved keys rejected by the webhook.
	Labels      *map[string]string `json:"labels,omitempty"`
	Annotations *map[string]string `json:"annotations,omitempty"`
	// Schedule replaces the schedule override; a zero struct clears it
	// (back to the template's schedule).
	Schedule *waasv1alpha2.WorkspaceSchedule `json:"schedule,omitempty"`
	// ProtocolSettings are the user's values for the settings the
	// template opens to its users (the "protocolParams" right), applied
	// at the desktop's next restart.
	ProtocolSettings *map[string]string `json:"protocolSettings,omitempty"`
}

// UpdateOverrides reconfigures an instantiated workspace's runtime
// deviations (env, node placement, sizing). The admission webhook
// re-runs CheckOverrides on the update — the UI mirrors the rights and
// the webhook's "[Reason] message" denial comes back as a 403. This
// service judges one case itself, the one the webhook cannot see: a
// caller who lost the admin role the workspace was created with
// (checkChangeAsCaller). The change
// reaches the live desktop at the next scale-up boundary or on manual
// reload (docs/adr/0001); the drift badge flags it meanwhile.
func (s *WorkspaceService) UpdateOverrides(ctx context.Context, actor Actor, id string, in UpdateOverridesInput) (*model.Workspace, error) {
	if in.Env == nil && in.NodeSelector == nil && in.Tolerations == nil && in.Resources == nil &&
		in.Labels == nil && in.Annotations == nil && in.Schedule == nil && in.ProtocolSettings == nil {
		return nil, apierror.BadRequest("no override field provided (env, nodeSelector, tolerations, resources, labels, annotations, schedule, protocolSettings)")
	}
	if in.Env != nil {
		if err := rejectValueFromEnv(*in.Env); err != nil {
			return nil, err
		}
	}
	// Parse the sizing before the retry loop: a malformed quantity is a
	// 400 regardless of what the cluster holds.
	var rr *corev1.ResourceRequirements
	if in.Resources != nil {
		var err error
		rr, err = requirementsFrom(*in.Resources)
		if err != nil {
			return nil, err
		}
	}
	ws, err := s.updateWithConflictRetry(ctx, actor, id, func(ws *waasv1alpha2.Workspace) error {
		stored := ws.Spec.DeepCopy()
		ov := ws.Spec.Overrides
		if ov == nil {
			ov = &waasv1alpha2.WorkspaceOverrides{}
		}
		// Empty collections normalize to nil: "cleared" and "never set" must
		// be the same state on the CR (presence = override).
		if in.Env != nil {
			ov.Env = *in.Env
			if len(ov.Env) == 0 {
				ov.Env = nil
			}
		}
		if in.NodeSelector != nil {
			ov.NodeSelector = *in.NodeSelector
			if len(ov.NodeSelector) == 0 {
				ov.NodeSelector = nil
			}
		}
		if in.Tolerations != nil {
			ov.Tolerations = *in.Tolerations
			if len(ov.Tolerations) == 0 {
				ov.Tolerations = nil
			}
		}
		if in.Labels != nil {
			ov.Labels = *in.Labels
			if len(ov.Labels) == 0 {
				ov.Labels = nil
			}
		}
		if in.Annotations != nil {
			ov.Annotations = *in.Annotations
			if len(ov.Annotations) == 0 {
				ov.Annotations = nil
			}
		}
		if in.Schedule != nil {
			ov.Schedule = in.Schedule
			// A zero struct clears the override, like the empty collections
			// above: back to the template's schedule.
			if reflect.DeepEqual(*in.Schedule, waasv1alpha2.WorkspaceSchedule{}) {
				ov.Schedule = nil
			}
		}
		if in.ProtocolSettings != nil {
			ov.ProtocolSettings = *in.ProtocolSettings
			if len(ov.ProtocolSettings) == 0 {
				ov.ProtocolSettings = nil
			}
		}
		// An all-empty overrides block means "no deviation": store nil, as a
		// creation without overrides would.
		if reflect.DeepEqual(*ov, waasv1alpha2.WorkspaceOverrides{}) {
			ov = nil
		}
		ws.Spec.Overrides = ov
		if in.ProtocolSettings != nil {
			if tpl := s.templateOf(ctx, ws); tpl != nil {
				if err := rejectUnknownSettings(ws, tpl); err != nil {
					return err
				}
			}
		}
		if in.Resources != nil {
			ws.Spec.Resources = rr
		}
		return s.checkChangeAsCaller(ctx, actor, stored, ws)
	})
	if err != nil {
		return nil, err
	}
	// Same audit contract as workspace.overrides_applied at creation:
	// field names and env var NAMES, never values (an env override may
	// carry a credential).
	s.audit.Record(ctx, actor, "workspace.overrides_updated", "workspace", id,
		"name="+ws.Name+" "+updateOverridesSummary(in))
	m := s.view(ctx, ws, s.templateOf(ctx, ws))
	return &m, nil
}

// checkChangeAsCaller judges an update with the caller's current rights
// when the workspace carries the admin role and the caller does not: the
// role annotation is frozen at creation, so the webhook cannot judge
// this. Only what the update changes is judged, on a copy under the
// caller's identity of today: what an admin stored stays, never blocks
// another edit, and can always be removed. A field is removable when
// cleared as a whole: trimming it is a change like any other.
func (s *WorkspaceService) checkChangeAsCaller(ctx context.Context, actor Actor, stored *waasv1alpha2.WorkspaceSpec, ws *waasv1alpha2.Workspace) error {
	if actor.Role == string(auth.RoleAdmin) || ws.Annotations[waasv1alpha2.AnnotationRole] != string(auth.RoleAdmin) {
		return nil
	}
	judged := &waasv1alpha2.Workspace{Spec: *ws.Spec.DeepCopy()}
	judged.Spec.TargetNamespace = "" // immutable: never part of the change
	if equality.Semantic.DeepEqual(stored.Resources, judged.Spec.Resources) {
		judged.Spec.Resources = nil
	}
	// Settings are granted name by name: only the names added or changed
	// are judged. Their values, and the quality rule that spans several,
	// are judged on the whole map (rejectUnknownSettings, the webhook).
	var settings []string
	unchanged := judged.Spec.Resources == nil
	if ov := judged.Spec.Overrides; ov != nil {
		was := stored.Overrides
		if was == nil {
			was = &waasv1alpha2.WorkspaceOverrides{}
		}
		for _, name := range slices.Sorted(maps.Keys(ov.ProtocolSettings)) {
			if old, ok := was.ProtocolSettings[name]; !ok || old != ov.ProtocolSettings[name] {
				settings = append(settings, name)
			}
		}
		ov.ProtocolSettings = nil
		now, before := reflect.ValueOf(ov).Elem(), reflect.ValueOf(was).Elem()
		for i := range now.NumField() {
			if equality.Semantic.DeepEqual(now.Field(i).Interface(), before.Field(i).Interface()) {
				now.Field(i).SetZero()
			}
		}
		unchanged = unchanged && len(settings) == 0 && now.IsZero()
	}
	// Nothing to judge needs no template and no policy.
	if unchanged {
		return nil
	}
	tpl, _, err := s.templateEntry(ctx, ws, "")
	if apierrors.IsNotFound(err) {
		return apierror.Conflict(fmt.Sprintf("template %q is gone: the change cannot be checked against your rights", ws.Spec.TemplateRef))
	}
	if err != nil {
		return fmt.Errorf("getting template %s: %w", ws.Spec.TemplateRef, err)
	}
	user, err := s.users.FindByID(ctx, actor.ID)
	if err != nil {
		return fmt.Errorf("looking up user %s: %w", actor.ID, err)
	}
	policies, err := s.policies(ctx)
	if err != nil {
		return err
	}
	judged.Annotations = identityAnnotations(user)
	id := identityFor(user)
	pol, _, denial := policy.Resolve(policies, id)
	if denial == nil {
		denial = policy.CheckOverrides(judged, tpl, pol, id, s.defaultNamespacePattern)
	}
	if denial == nil && len(settings) > 0 {
		settable := policy.SettableProtocolSettings(judged, tpl, pol)
		if i := slices.IndexFunc(settings, func(name string) bool { return !slices.Contains(settable, name) }); i >= 0 {
			denial = &policy.Denial{Reason: policy.ReasonOverrideNotAllowed,
				Message: fmt.Sprintf("overrides.protocolSettings: %q is not open to you", settings[i])}
		}
	}
	if denial == nil {
		return nil
	}
	// Same shape and audit line as a webhook denial.
	msg := fmt.Sprintf("[%s] %s", denial.Reason, denial.Message)
	s.audit.Record(ctx, actor, "workspace.denied", "workspace", string(ws.UID), msg)
	return apierror.Forbidden(msg)
}

// rejectValueFromEnv refuses any override env entry sourced from a
// valueFrom reference (secretKeyRef, configMapKeyRef, fieldRef,
// resourceFieldRef): a tenant override must carry literal values only —
// a reference would resolve co-located Secrets into the desktop's
// environment. Secret injection is a template/admin channel. Shared by
// the create and update paths; the admission webhook enforces the same
// rule as the canonical barrier — this is the early 400 for UX.
func rejectValueFromEnv(env []corev1.EnvVar) error {
	for i := range env {
		if env[i].ValueFrom != nil {
			return apierror.BadRequest(fmt.Sprintf(
				"overrides.env[%q]: valueFrom is not permitted in an override; only a literal value is allowed (inject Secrets via a WorkspaceTemplate)",
				env[i].Name))
		}
	}
	return nil
}

// rejectUnknownSettings is the early 400 for an overrides.protocolSettings
// name or value the settings catalogue refuses whoever asks. The right
// and the template's userParams stay the admission webhook's to judge.
func rejectUnknownSettings(ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) error {
	if d := policy.CheckProtocolSettings(ws, tpl, nil, policy.Identity{}, true); d != nil {
		return apierror.BadRequest(d.Message)
	}
	return nil
}

// updateOverridesSummary renders the audit-safe description of one
// overrides update: the replaced fields and env var names, no values.
func updateOverridesSummary(in UpdateOverridesInput) string {
	var parts []string
	if in.Env != nil {
		names := make([]string, 0, len(*in.Env))
		for _, e := range *in.Env {
			names = append(names, e.Name)
		}
		parts = append(parts, "env="+strings.Join(names, ","))
	}
	if in.NodeSelector != nil {
		parts = append(parts, "nodeSelector")
	}
	if in.Tolerations != nil {
		parts = append(parts, "tolerations")
	}
	if in.Resources != nil {
		parts = append(parts, "resources")
	}
	if in.Labels != nil {
		parts = append(parts, "labels")
	}
	if in.Annotations != nil {
		parts = append(parts, "annotations")
	}
	if in.Schedule != nil {
		parts = append(parts, "schedule")
	}
	if in.ProtocolSettings != nil {
		parts = append(parts, "protocolSettings="+strings.Join(slices.Sorted(maps.Keys(*in.ProtocolSettings)), ","))
	}
	return "updated: " + strings.Join(parts, " ")
}

// Reload asks the operator for ONE immediate convergence boundary: the
// desktop restarts now on its up-to-date configuration (a pending
// template edit or override change). Implemented as a dedicated
// one-shot annotation — NOT a pause/resume: spec.paused and the
// manual-state-at annotation stay untouched, so a reload can never
// disturb the schedule conflict resolution (rule B) or the pause
// intent.
func (s *WorkspaceService) Reload(ctx context.Context, actor Actor, id string) (*model.Workspace, error) {
	ws, err := s.updateWithConflictRetry(ctx, actor, id, func(ws *waasv1alpha2.Workspace) error {
		if ws.Status.Phase != waasv1alpha2.PhaseRunning {
			return apierror.Conflict(fmt.Sprintf(
				"workspace is %s, not Running; pending changes apply when it next starts", ws.Status.Phase))
		}
		if ws.Annotations == nil {
			ws.Annotations = map[string]string{}
		}
		ws.Annotations[waasv1alpha2.AnnotationReloadRequestedAt] = time.Now().UTC().Format(time.RFC3339)
		return nil
	})
	if err != nil {
		return nil, err
	}
	s.audit.Record(ctx, actor, "workspace.reloaded", "workspace", id, "name="+ws.Name)
	m := s.view(ctx, ws, s.templateOf(ctx, ws))
	return &m, nil
}
