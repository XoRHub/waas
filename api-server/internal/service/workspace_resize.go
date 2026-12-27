package service

import (
	"context"
	"fmt"
	"log/slog"
	"slices"

	corev1 "k8s.io/api/core/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/api-server/internal/apierror"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
)

// PodExecutor runs a fixed command inside a workspace pod — the narrow
// abstraction over pods/exec that the resize feature needs. Injected so
// dev mode (no cluster) and tests run without SPDY.
type PodExecutor interface {
	Exec(ctx context.Context, namespace, pod, container string, command []string) error
}

// WithPodExecutor wires the pods/exec implementation (same optional
// setter style as WithRemoteWorkspaces). Nil = the endpoint answers 503.
func (s *WorkspaceService) WithPodExecutor(exec PodExecutor) *WorkspaceService {
	s.exec = exec
	return s
}

// ResizeInput is the desired desktop geometry, in pixels.
type ResizeInput struct {
	Width  int `json:"width"`
	Height int `json:"height"`
}

// Resize bounds: wide enough for an 8K display, tight enough that a
// bogus client cannot ask Xvnc for an absurd framebuffer. Defense in
// depth — waas-resize re-validates its argument format in the pod.
const (
	minResizeDimension = 100
	maxResizeDimension = 7680
)

// Resize changes the RUNNING desktop's resolution by executing the
// image's waas-resize helper (RandR against Xvnc) inside the workspace
// pod. This is a WaaS-specific mechanism, NOT guacd's native resize:
// Guacamole's VNC client never sends one mid-session, so RandR inside
// the pod is the only path that reaches Xvnc (ADR 0006,
// docs/adr/0006-session-resize-pod-exec.md).
// Linux pods only by construction — a windows workspace is a KubeVirt
// VM with no pod to exec into, and the frontend never calls this for
// it.
//
// Deliberately narrow: a fixed argv (never a shell), two integers
// validated before anything is built, and the same authorization as
// every other session action (fetchByID: owner or admin).
func (s *WorkspaceService) Resize(ctx context.Context, actor Actor, id string, in ResizeInput) error {
	if in.Width < minResizeDimension || in.Width > maxResizeDimension ||
		in.Height < minResizeDimension || in.Height > maxResizeDimension {
		return apierror.BadRequest(fmt.Sprintf("width and height must be between %d and %d",
			minResizeDimension, maxResizeDimension))
	}
	ws, err := s.fetchByID(ctx, actor, id)
	if err != nil {
		// A remote-workspace id deserves an explicit answer, not a bare
		// 404: remote machines have no pod at all (model.go — no
		// template, no operator lifecycle, no compute).
		if apierror.IsNotFound(err) && s.remotes != nil {
			if rw, rerr := s.remotes.FindByID(ctx, id); rerr == nil && rw.OwnerID == actor.ID {
				return apierror.BadRequest("remote workspaces cannot be resized: they have no pod")
			}
		}
		return err
	}
	if ws.Status.Phase != waasv1alpha2.PhaseRunning {
		return apierror.Conflict(fmt.Sprintf("workspace is %s, not Running", ws.Status.Phase))
	}
	if s.exec == nil {
		return apierror.Unavailable("resize is not available on this deployment (no cluster exec)")
	}

	pod, err := s.workspacePod(ctx, ws)
	if err != nil {
		return err
	}
	command := []string{"waas-resize", fmt.Sprintf("%dx%d", in.Width, in.Height)}
	if err := s.exec.Exec(ctx, pod.Namespace, pod.Name, pod.Spec.Containers[0].Name, command); err != nil {
		return apierror.Unavailable(fmt.Sprintf("resize failed: %v", err))
	}
	s.audit.Record(ctx, actor, "workspace.resized", "workspace", id,
		fmt.Sprintf("name=%s mode=%dx%d", ws.Name, in.Width, in.Height))
	return nil
}

// workspacePods resolves the Running, non-terminating pods of a
// workspace by the operator's ownership label in the workload namespace:
// the only pod resolution in api-server. One is expected; a rollout may
// briefly show two.
func (s *WorkspaceService) workspacePods(ctx context.Context, ws *waasv1alpha2.Workspace) ([]*corev1.Pod, error) {
	pods := &corev1.PodList{}
	if err := s.kube.List(ctx, pods, client.InNamespace(ws.EffectiveTargetNamespace()),
		client.MatchingLabels{waasv1alpha2.LabelWorkspace: ws.Name}); err != nil {
		return nil, fmt.Errorf("listing pods of workspace %s: %w", ws.Name, err)
	}
	var running []*corev1.Pod
	for i := range pods.Items {
		p := &pods.Items[i]
		if p.Status.Phase == corev1.PodRunning && p.DeletionTimestamp == nil && len(p.Spec.Containers) > 0 {
			running = append(running, p)
		}
	}
	return running, nil
}

// workspacePod is THE pod of a workspace: the first of workspacePods.
func (s *WorkspaceService) workspacePod(ctx context.Context, ws *waasv1alpha2.Workspace) (*corev1.Pod, error) {
	pods, err := s.workspacePods(ctx, ws)
	if err != nil {
		return nil, err
	}
	if len(pods) == 0 {
		return nil, apierror.Conflict("no running pod found for this workspace")
	}
	return pods[0], nil
}

// agentServes reports whether a waas-agent serves the workspace's
// sessions of the named protocol: its template runs the agent for it
// and every running pod of the workspace carries the sidecar. The
// template alone is not enough: a pod started before the agent was
// declared (or existed), an operator without the agent image or a
// password the sidecar cannot read leave port 4800 to whatever the
// desktop runs, and wwt would hand it the session password.
// Fails closed (no pod, a list error). On kasmvnc the sidecar also
// counts under the name v0.8.0 gave it, until those pods restart.
func (s *WorkspaceService) agentServes(ctx context.Context, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate, name string) bool {
	if !tpl.Spec.AgentServes(name) {
		return false
	}
	pods, err := s.workspacePods(ctx, ws)
	if err != nil {
		slog.ErrorContext(ctx, "listing the workspace's pods failed; its sessions get no waas-agent", "workspace", ws.Name, "error", err)
		return false
	}
	if len(pods) == 0 {
		return false
	}
	names := []string{waasagent.ContainerName}
	// The protocols whose agent is on by default (kasmvnc) are the ones
	// v0.8.0 already ran it for.
	if info, _ := protocol.Lookup(name); !info.AgentOptIn {
		names = append(names, waasagent.LegacyKasmVNCContainerName)
	}
	for _, p := range pods {
		if !slices.ContainsFunc(p.Spec.Containers, func(c corev1.Container) bool { return slices.Contains(names, c.Name) }) {
			return false
		}
	}
	return true
}
