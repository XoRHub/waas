package controller

import (
	"context"
	"crypto/rand"
	"encoding/hex"
	"fmt"

	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol"
)

// Generated session passwords.
//
// When a template serves a protocol WITHOUT an explicit password source
// (template/override env, credentialsSecretRef), the operator generates
// a random per-workspace password so that no two workspaces share one
// and nothing secret lands in a CR. Each protocol says whether it wants
// one and under which names (kasm_credentials.go, desktop_credentials.go);
// a workspace gets AT MOST ONE, because every mechanism shares the
// pod-copy Secret name. It materializes as TWO Secrets:
//
//   - Credential.SecretName in the CR namespace: the copy the api-server
//     resolves at connect time (its Secret RBAC is scoped there).
//     Owner-referenced to the Workspace, so it is garbage-collected with
//     the CR.
//   - <workloadName> in the pod namespace: what the pod's secretKeyRef
//     reads (env can only reference Secrets in the pod's own namespace —
//     the same-namespace constraint in docs/placement.md). Named like
//     every other content object so the teardown finalizer's name-based
//     sweep deletes it, and labeled so the namespace janitor counts it
//     as content.

// credentialDriver stands in for a protocol driver until the real ones
// exist (ADR 0005 lot 1, sub-lot 1c-3): a temporary bridge, removed then.
// shortcut: only Name and Credentials are implemented (any other Driver
// method panics on the nil embedded interface); swap each entry of
// credentialDrivers for the real driver in 1c-3.
type credentialDriver struct {
	protocol.Driver
	name        string
	credentials func(*waasv1alpha1.Workspace, *waasv1alpha1.WorkspaceTemplate) protocol.Credential
}

func (d credentialDriver) Name() string { return d.name }

func (d credentialDriver) Credentials(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) protocol.Credential {
	return d.credentials(ws, tpl)
}

// credentialDrivers is a real Registry for its order: the exclusive
// protocols first, so kasmvnc keeps winning over vnc on a template
// stored before the exclusivity rule.
var credentialDrivers = func() *protocol.Registry {
	r, err := protocol.NewRegistry(
		credentialDriver{name: string(waasv1alpha1.ProtocolKasmVNC), credentials: kasmCredential},
		credentialDriver{name: string(waasv1alpha1.ProtocolVNC), credentials: desktopCredential},
		credentialDriver{name: string(waasv1alpha1.ProtocolRDP), credentials: desktopCredential},
	)
	if err != nil {
		panic(err)
	}
	return r
}()

// generatedCredential is THIS workspace's operator-generated password:
// the one of the first driver that asks for it, or the zero value when
// every protocol has an explicit source. Must stay aligned with the
// api-server's fallback (password still empty after every explicit
// source → read the generated Secret).
func generatedCredential(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) protocol.Credential {
	for _, d := range credentialDrivers.All() {
		if cred := d.Credentials(ws, tpl); cred.Generated {
			return cred
		}
	}
	return protocol.Credential{}
}

// overrideEnvOf is the template env under the workspace's overrides,
// UNSANITIZED: it deliberately preserves the pre-refactor behaviour
// (byte-identical), which is a KNOWN BUG. A legacy valueFrom override of
// VNC_PW / WAAS_DESKTOP_PASSWORD counts as an explicit password source
// here (so nothing is generated) although desktopEnv strips it from the
// pod (sanitizeOverrideEnv): the workspace ends up with no password env.
// Reachable only from CRs stored before the valueFrom guard (webhook and
// api-server now refuse them). Fix, in its own commit: use
// sanitizeOverrideEnv here, then flip the two "known bug, pinned" cases of
// credentialCases.
func overrideEnvOf(ws *waasv1alpha1.Workspace, tpl *waasv1alpha1.WorkspaceTemplate) []corev1.EnvVar {
	var overrides []corev1.EnvVar
	if ws.Spec.Overrides != nil {
		overrides = ws.Spec.Overrides.Env
	}
	return mergeEnv(tpl.Spec.Env, overrides)
}

// ensureCredential creates (create-only) the resolver copy and keeps the
// pod-namespace copy in sync with it. The password is generated once and
// never rotated by the operator: rotating means deleting the resolver
// copy and rolling the workload.
func (r *WorkspaceReconciler) ensureCredential(ctx context.Context, ws *waasv1alpha1.Workspace, cred protocol.Credential) error {
	if !cred.Generated {
		return nil
	}

	var password string
	resolverKey := client.ObjectKey{Namespace: ws.Namespace, Name: cred.SecretName}
	resolver := &corev1.Secret{}
	err := r.Get(ctx, resolverKey, resolver)
	switch {
	case apierrors.IsNotFound(err):
		if password, err = randomPassword(); err != nil {
			return fmt.Errorf("generating %s password: %w", cred.Label, err)
		}
		resolver = &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:      resolverKey.Name,
				Namespace: resolverKey.Namespace,
				Labels:    workspaceLabels(ws),
			},
			StringData: map[string]string{"password": password},
		}
		if err := r.setOwnerIfLocal(ws, resolver); err != nil {
			return fmt.Errorf("setting owner on %s secret: %w", cred.Label, err)
		}
		if err := r.Create(ctx, resolver); err != nil {
			if !apierrors.IsAlreadyExists(err) {
				return fmt.Errorf("creating %s secret %s: %w", cred.Label, resolverKey.Name, err)
			}
			// Lost a create race: the existing password wins.
			if err := r.Get(ctx, resolverKey, resolver); err != nil {
				return fmt.Errorf("re-fetching %s secret: %w", cred.Label, err)
			}
			password = secretPassword(resolver)
		}
	case err != nil:
		return fmt.Errorf("fetching %s secret %s: %w", cred.Label, resolverKey.Name, err)
	default:
		password = secretPassword(resolver)
	}

	// Pod-side copy: same name as the workload so the teardown sweep
	// catches it. When the workspace is unplaced both copies live in the
	// CR namespace under different names — harmless.
	key := computeKey(ws)
	podCopy := &corev1.Secret{}
	err = r.Get(ctx, key, podCopy)
	switch {
	case apierrors.IsNotFound(err):
		podCopy = &corev1.Secret{
			ObjectMeta: metav1.ObjectMeta{
				Name:      key.Name,
				Namespace: key.Namespace,
				Labels:    workspaceLabels(ws),
			},
			StringData: map[string]string{"password": password},
		}
		if err := r.setOwnerIfLocal(ws, podCopy); err != nil {
			return fmt.Errorf("setting owner on %s pod secret: %w", cred.Label, err)
		}
		if err := r.Create(ctx, podCopy); err != nil && !apierrors.IsAlreadyExists(err) {
			return fmt.Errorf("creating %s pod secret %s: %w", cred.Label, key.Name, err)
		}
	case err != nil:
		return fmt.Errorf("fetching %s pod secret %s: %w", cred.Label, key.Name, err)
	case secretPassword(podCopy) != password:
		// Drift (e.g. manual rotation of the resolver copy): converge on
		// the resolver copy — what connect uses must be what the pod got.
		podCopy.Data = nil
		podCopy.StringData = map[string]string{"password": password}
		if err := r.Update(ctx, podCopy); err != nil {
			return fmt.Errorf("syncing %s pod secret %s: %w", cred.Label, key.Name, err)
		}
	}
	return nil
}

// secretPassword reads the password whether the server materialized
// StringData into Data already or not (the fake test client does not).
func secretPassword(s *corev1.Secret) string {
	if v, ok := s.Data["password"]; ok {
		return string(v)
	}
	return s.StringData["password"]
}

func randomPassword() (string, error) {
	buf := make([]byte, 16)
	if _, err := rand.Read(buf); err != nil {
		return "", err
	}
	return hex.EncodeToString(buf), nil
}
