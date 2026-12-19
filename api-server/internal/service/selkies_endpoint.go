package service

import (
	"context"
	"fmt"
	"net/http"
	"net/netip"
	"net/url"

	"golang.org/x/sync/errgroup"
	corev1 "k8s.io/api/core/v1"
	"k8s.io/utils/ptr"
	"sigs.k8s.io/controller-runtime/pkg/client"

	waas "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/pkg/selkies"
	stream "github.com/xorhub/waas/shared/selkies"
)

// resolveSelkiesEndpoint only reads a live managed Pod and its UID-bound
// resolver Secret in the Workspace CR namespace. It never dials a Service
// address or a destination supplied by the caller.
func (s *WorkspaceService) resolveSelkiesEndpoint(ctx context.Context, ws *waas.Workspace, tpl *waas.WorkspaceTemplate) (endpoint *url.URL, transport *http.Transport, master string, err error) {
	data, master, _, err := s.selkiesEndpointSnapshot(ctx, ws, tpl)
	if err != nil {
		return nil, nil, "", err
	}
	endpoint, transport, err = data.PinnedTransport()
	if err != nil {
		return nil, nil, "", err
	}
	return endpoint, transport, master, nil
}

func (s *WorkspaceService) selkiesEndpointSnapshot(ctx context.Context, ws *waas.Workspace, tpl *waas.WorkspaceTemplate) (stream.Endpoint, string, selkies.RuntimeSettings, error) {
	unavailable := fmt.Errorf("the Selkies endpoint is unavailable")
	if ws == nil || ws.Namespace != s.namespace || !ws.DeletionTimestamp.IsZero() || ws.Spec.Paused || ws.Status.Phase != waas.PhaseRunning || ws.Status.Selkies == nil {
		return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
	}
	st := ws.Status.Selkies
	ns, name := ws.EffectiveTargetNamespace(), ws.EffectiveWorkloadName()
	if ns == ws.Namespace || st.IdentitySecret != ws.Name+"-selkies-resolver" ||
		st.PodUID == "" || st.PodIP == "" || st.ContainerID == "" || ws.UID == "" {
		return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
	}
	ip, parseErr := netip.ParseAddr(st.PodIP)
	if parseErr != nil || !ip.IsGlobalUnicast() || ip.Zone() != "" {
		return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
	}
	pod := &corev1.Pod{}
	secret := &corev1.Secret{}
	g, live := errgroup.WithContext(ctx)
	g.Go(func() error { return s.kube.Get(live, client.ObjectKey{Namespace: ns, Name: name}, pod) })
	g.Go(func() error {
		return s.kube.Get(live, client.ObjectKey{Namespace: ws.Namespace, Name: st.IdentitySecret}, secret)
	})
	if g.Wait() != nil || ctx.Err() != nil || !pod.DeletionTimestamp.IsZero() || pod.Status.Phase != corev1.PodRunning ||
		pod.Spec.HostNetwork || pod.Spec.HostPID || pod.Spec.HostIPC ||
		ptr.Deref(pod.Spec.ShareProcessNamespace, false) || ptr.Deref(pod.Spec.AutomountServiceAccountToken, true) ||
		len(pod.Spec.InitContainers) != 0 || len(pod.Spec.EphemeralContainers) != 0 || len(pod.Spec.Containers) != 2 ||
		string(pod.UID) != st.PodUID || pod.Status.PodIP != ip.String() ||
		pod.Labels[selkies.ManagedLabel] != "true" || pod.Labels["waas.xorhub.io/selkies-namespace-owner"] != string(ws.UID) {
		return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
	}
	if tpl != nil {
		for _, c := range pod.Spec.Containers {
			if c.Image != tpl.Spec.Image {
				return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
			}
		}
	}
	ready := false
	for _, c := range pod.Status.ContainerStatuses {
		ready = ready || (c.Name == selkies.Protocol && c.Ready && c.ContainerID == st.ContainerID)
	}
	if !ready {
		return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
	}
	if secret.Labels["waas.xorhub.io/selkies-namespace-owner"] != string(ws.UID) ||
		secret.Annotations["waas.xorhub.io/selkies-bound-pod"] != st.PodUID || len(secret.Data["master-token"]) != 43 {
		return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
	}
	settings, err := selkies.SettingsFromPod(pod)
	if err != nil {
		return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
	}
	// Authorization already read the approved template live for this request.
	// Revocation can resolve the running generation even after approval changes.
	if tpl != nil && (selkies.NestedWayland(tpl) != settings.NestedWayland ||
		selkies.PlasmaDesktop(tpl) != settings.PlasmaDesktop) {
		return stream.Endpoint{}, "", selkies.RuntimeSettings{}, unavailable
	}
	return stream.Endpoint{DNSName: name + "." + ns + ".svc.cluster.local", IP: ip.String(), LeafPEM: string(secret.Data["tls.crt"])}, string(secret.Data["master-token"]), settings, nil
}
