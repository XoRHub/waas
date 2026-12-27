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

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/protocol"
)

// Generated session passwords.
//
// When a template serves a protocol WITHOUT an explicit password source
// (template/override env, credentialsSecretRef), the operator generates
// a random per-workspace password so that no two workspaces share one
// and nothing secret lands in a CR. Each protocol's driver says whether
// it wants one and under which names (protocol.Driver.Credentials); a
// workspace gets AT MOST ONE, because every mechanism shares the
// pod-copy Secret name. It materializes as TWO Secrets:
//
//   - Credential.SecretName in the CR namespace: the copy the api-server
//     resolves at connect time (its Secret RBAC is scoped there).
//     Owner-referenced to the Workspace, so it is garbage-collected with
//     the CR.
//   - <workloadName> in the pod namespace: what the pod's secretKeyRef
//     reads (env can only reference Secrets in the pod's own
//     namespace). Named like
//     every other content object so the teardown finalizer's name-based
//     sweep deletes it, and labeled so the namespace janitor counts it
//     as content.

// generatedCredential is THIS workspace's operator-generated password:
// the one of the first enabled driver that asks for it (registry order:
// the exclusive protocols first, so theirs keeps winning on a template
// stored before the exclusivity rule), or the zero value when
// every protocol has an explicit source. Must stay aligned with the
// api-server's fallback (password still empty after every explicit
// source → read the generated Secret).
func generatedCredential(enabled []protocol.Driver, ws *waasv1alpha2.Workspace, tpl *waasv1alpha2.WorkspaceTemplate) protocol.Credential {
	for _, d := range enabled {
		if cred := d.Credentials(ws, tpl); cred.Generated {
			return cred
		}
	}
	return protocol.Credential{}
}

// ensureCredential creates (create-only) the resolver copy and keeps the
// pod-namespace copy in sync with it. The password is generated once and
// never rotated by the operator: rotating means deleting the resolver
// copy and rolling the workload.
func (r *WorkspaceReconciler) ensureCredential(ctx context.Context, ws *waasv1alpha2.Workspace, cred protocol.Credential) error {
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
	case !ownedBy(podCopy, ws):
		return r.requireOwned(podCopy, ws)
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
