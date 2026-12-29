// Package smoke is the per-protocol connection gate: for every protocol
// under test (WAAS_SMOKE_PROTOCOLS — by default vnc and kasmvnc, the set
// the k3d dev env can serve; rdp needs an os: windows KubeVirt template
// and is opted in where one exists) it creates a real workspace through
// the public API, waits for readiness and establishes a REAL session
// through wwt/guacd — the test is green only when guacd's protocol client
// actually reached the desktop (first "sync" instruction received, or the
// KasmVNC RFB banner; selkies, opt-in, proves its client page and
// WebSocket handshake). It exists because "the workspace is Ready" proves nothing
// about the session path: a NetworkPolicy locking guacd out, a wrong
// Status.Address or broken credentials all pass readiness and only die at
// connection time.
//
// When the deployment keeps the desktops' pages on a hostname of their own
// (/connect answers desktopsHost), the kasmvnc and selkies sessions are
// established there, after checking what each hostname refuses.
//
// It drives the SAME ingress the browser uses, so it needs a running
// deployment (make dev-up dev-build dev-load dev-deploy dev-load-images,
// or any validation environment):
//
//	WAAS_SMOKE_URL=http://waas.127.0.0.1.nip.io:8080 go test -timeout 60m ./test/smoke
//
// or simply `make smoke`. Without WAAS_SMOKE_URL the test skips, so plain
// `go test ./...` stays usable offline.
package smoke

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/url"
	"os"
	"os/exec"
	"slices"
	"strings"
	"testing"
	"time"

	"github.com/gorilla/websocket"
	"k8s.io/apimachinery/pkg/types"
	k8sclient "sigs.k8s.io/controller-runtime/pkg/client"

	"github.com/xorhub/waas/shared/protocol"
	"github.com/xorhub/waas/shared/waasagent"
)

type client struct {
	base  string
	token string
	http  *http.Client
	t     *testing.T
	// user is the account of a governed client.
	user string
	// kasm is shared by the copies of one run's client.
	kasm *kasmDesktops
}

func env(name, def string) string {
	if v := os.Getenv(name); v != "" {
		return v
	}
	return def
}

func TestProtocolConnections(t *testing.T) {
	base := os.Getenv("WAAS_SMOKE_URL")
	if base == "" {
		t.Skip("WAAS_SMOKE_URL not set — smoke test needs a running deployment (make smoke)")
	}
	c := &client{base: strings.TrimRight(base, "/"), http: &http.Client{Timeout: 30 * time.Second}, t: t, kasm: &kasmDesktops{}}
	c.login(env("WAAS_SMOKE_USER", "admin"), env("WAAS_SMOKE_PASSWORD", "admin123"))

	byProtocol := c.templatesByProtocol()
	protocols := strings.Split(env("WAAS_SMOKE_PROTOCOLS", "vnc,kasmvnc"), ",")
	for _, protocol := range protocols {
		protocol = strings.TrimSpace(protocol)
		// Sequential on purpose: parallel workspaces would race the
		// caller's aggregate quota and blur failure attribution.
		t.Run(protocol, func(t *testing.T) {
			tpl, ok := byProtocol[protocol]
			if !ok {
				t.Fatalf("no template serves protocol %q — the validation catalog must cover every protocol under test", protocol)
			}
			// Each subtest gets a client bound to ITS t: a failure must
			// abort the protocol under test, not the parent.
			sub := *c
			sub.t = t
			sub.connectOnce(t, tpl, protocol, sub.verifyReconnectAndResume)
		})
		c.runCapabilityChecks(t, protocol)
	}

	// Sidecars + init containers (workload.sidecars/initContainers): the
	// pod must still serve a real VNC session, the init container must
	// have run and the shared volume be mounted in desktop and sidecar.
	t.Run("vnc-sidecars", func(t *testing.T) {
		tpl := c.sidecarsTemplate()
		if tpl == "" {
			t.Skip("no template has sidecars and initContainers — seed ubuntu-sidecars (hack/dev/templates-dev.yaml) to cover it")
		}
		if _, err := exec.LookPath("kubectl"); err != nil {
			t.Skip("kubectl not in PATH — the sidecar check needs kubectl exec")
		}
		sub := *c
		sub.t = t
		sub.connectOnce(t, tpl, "vnc", verifySidecars)
	})
}

// verifyReconnectAndResume closes the session's stream and opens another
// session on the same workspace, then pauses the workspace and opens one on
// the desktop that comes back, in a new pod.
func (c *client) verifyReconnectAndResume(t *testing.T, ws workspaceInfo, conn sessionInfo) {
	c.endSession(t, ws, conn)
	c.endSession(t, ws, c.openSession(t, ws, conn.Protocol))
	t.Log("reconnected to the same workspace")

	kube, err := kubeClient()
	var before []types.UID
	if err != nil {
		t.Logf("pod replacement not checked: %v", err)
	} else if before = podUIDs(t, kube, ws.Name); len(before) == 0 {
		t.Fatalf("no pod is labeled for the running workspace %s: is the kubeconfig the deployment's?", ws.Name)
	}

	c.pause(t, &ws, kube)
	c.waitPhase(t, &ws, "Running") // resumes it
	if kube != nil {
		after := podUIDs(t, kube, ws.Name)
		if len(after) == 0 || slices.ContainsFunc(after, func(uid types.UID) bool { return slices.Contains(before, uid) }) {
			t.Fatalf("resume did not replace the pod: %v before the pause, %v after", before, after)
		}
		t.Logf("pod replaced: %v before the pause, %v after", before, after)
	}
	c.endSession(t, ws, c.openSession(t, ws, conn.Protocol))
	t.Log("reconnected after a pause and a resume")
}

// pause pauses the workspace and, with cluster access (kube not nil), waits
// for its pod to be gone.
func (c *client) pause(t *testing.T, ws *workspaceInfo, kube k8sclient.Client) {
	t.Helper()
	c.do("POST", "/api/v1/workspaces/"+ws.ID+"/pause", nil, nil)
	c.waitPhase(t, ws, "Paused")
	if kube == nil {
		return
	}
	deadline := time.Now().Add(readinessTimeout())
	for len(podUIDs(t, kube, ws.Name)) > 0 {
		if time.Now().After(deadline) {
			t.Fatalf("workspace %s is Paused and its pod still there after %s", ws.ID, readinessTimeout())
		}
		time.Sleep(time.Second)
	}
}

// endSession closes the session's stream and, on the guacd protocols,
// waits until the platform recorded the session's end. The kasmvnc and
// selkies sessions outlive their stream by design (waasagent.ReconnectGrace).
func (c *client) endSession(t *testing.T, ws workspaceInfo, conn sessionInfo) {
	t.Helper()
	conn.close()
	if info, _ := protocol.Lookup(conn.Protocol); info.Class != protocol.ClassGuacd {
		return
	}
	deadline := time.Now().Add(30 * time.Second)
	for {
		open, allowed := c.openSessions(ws.ID)
		if !allowed {
			t.Log("session end not checked: WAAS_SMOKE_USER is not an admin")
			return
		}
		if open == 0 {
			t.Log("session ended with its tunnel")
			return
		}
		if time.Now().After(deadline) {
			t.Fatalf("%d session(s) of workspace %s still open 30s after the tunnel closed", open, ws.ID)
		}
		time.Sleep(time.Second)
	}
}

// openSessions counts still-open session rows for one workspace through
// the admin sessions endpoint; false when the account is not an admin.
func (c *client) openSessions(workspaceID string) (int, bool) {
	c.t.Helper()
	status, raw := c.send("GET", "/api/v1/sessions?page_size=100", nil)
	if status == http.StatusForbidden {
		return 0, false
	}
	var envelope struct {
		Data []struct {
			WorkspaceID string  `json:"workspaceId"`
			EndedAt     *string `json:"endedAt"`
		} `json:"data"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil || status != http.StatusOK {
		c.t.Fatalf("listing sessions: status %d: %v (%.200s)", status, err, raw)
	}
	open := 0
	for _, s := range envelope.Data {
		if s.WorkspaceID == workspaceID && s.EndedAt == nil {
			open++
		}
	}
	return open, true
}

// verifyFiles uploads a file to the session's home through wwt and the
// waas-agent, then finds it in the listing and downloads it back: the
// caller's policy must grant file transfer both ways (the dev admin's does).
func (c *client) verifyFiles(t *testing.T, _ workspaceInfo, conn sessionInfo) {
	content := []byte("waas smoke " + conn.SessionID + "\n\x00\xff")
	name := c.uploadFile(t, conn, content)
	if listed := c.uploads(t, conn); !slices.Contains(listed, name) {
		t.Fatalf("%s is not in the listing of %s: %v", name, waasagent.DefaultUploadDir, listed)
	}

	got := c.agentFiles(t, conn, http.MethodGet, waasagent.PathDownload, waasagent.DefaultUploadDir+"/"+name, "", nil)
	if !bytes.Equal(got, content) {
		t.Fatalf("downloaded %q, uploaded %q", got, content)
	}
	t.Logf("%s uploaded, listed and downloaded back through the waas-agent", name)
}

// filesForm is the multipart body of an upload of one file, and its type.
func filesForm(t *testing.T, content []byte) (string, *bytes.Buffer) {
	t.Helper()
	var form bytes.Buffer
	mw := multipart.NewWriter(&form)
	part, err := mw.CreateFormFile("files", "waas-smoke.bin")
	if err != nil {
		t.Fatal(err)
	}
	part.Write(content)
	mw.Close()
	return mw.FormDataContentType(), &form
}

// uploadFile uploads one file to the session's default upload directory and
// returns the name it was stored under.
func (c *client) uploadFile(t *testing.T, conn sessionInfo, content []byte) string {
	t.Helper()
	contentType, form := filesForm(t, content)
	var uploaded struct {
		Stored []string `json:"stored"`
	}
	body := c.agentFiles(t, conn, http.MethodPost, waasagent.PathUpload, "", contentType, form)
	if err := json.Unmarshal(body, &uploaded); err != nil || len(uploaded.Stored) != 1 {
		t.Fatalf("upload stored %v, want one file: %v (%.200s)", uploaded.Stored, err, body)
	}
	return uploaded.Stored[0]
}

// uploads lists the names in the session's default upload directory.
func (c *client) uploads(t *testing.T, conn sessionInfo) []string {
	t.Helper()
	var entries []struct {
		Name string `json:"name"`
	}
	body := c.agentFiles(t, conn, http.MethodGet, waasagent.PathList, waasagent.DefaultUploadDir, "", nil)
	if err := json.Unmarshal(body, &entries); err != nil {
		t.Fatalf("decoding the listing: %v (%.200s)", err, body)
	}
	var names []string
	for _, e := range entries {
		names = append(names, e.Name)
	}
	return names
}

// agentFiles calls one file route of the session's waas-agent through wwt
// and returns the body of its 200.
func (c *client) agentFiles(t *testing.T, conn sessionInfo, method, route, path, contentType string, body io.Reader) []byte {
	t.Helper()
	status, raw := c.agentRequest(t, conn, method, route, path, contentType, body)
	if status != http.StatusOK {
		t.Fatalf("%s %s through the waas-agent: status %d: %.200s", method, route, status, raw)
	}
	return raw
}

// agentRequest calls one file route of the session's waas-agent through wwt
// and returns its status and body.
func (c *client) agentRequest(t *testing.T, conn sessionInfo, method, route, path, contentType string, body io.Reader) (int, []byte) {
	t.Helper()
	req, err := http.NewRequest(method, fmt.Sprintf("%s/p/agent/%s/waas%s?path=%s&token=%s",
		c.base, conn.SessionID, route, url.QueryEscape(path), url.QueryEscape(conn.ConnectionToken)), body)
	if err != nil {
		t.Fatal(err)
	}
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		t.Fatalf("%s %s through the waas-agent: %v", method, route, withoutURL(err))
	}
	defer resp.Body.Close()
	raw, err := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	if err != nil {
		t.Fatalf("%s %s through the waas-agent: status %d: %v", method, route, resp.StatusCode, err)
	}
	return resp.StatusCode, raw
}

// withoutURL strips the URL net/http puts in its errors: it carries the
// connection token.
func withoutURL(err error) error {
	var urlErr *url.Error
	if errors.As(err, &urlErr) {
		return urlErr.Err
	}
	return err
}

func TestWithoutURL(t *testing.T) {
	_, err := http.Get("nowhere://host/?token=secret")
	if err == nil || strings.Contains(withoutURL(err).Error(), "secret") {
		t.Errorf("got %v, want an error without the token", err)
	}
}

// kubectlExec prepares a command in one container of the workspace's pod.
func kubectlExec(ctx context.Context, ws workspaceInfo, container string, command ...string) *exec.Cmd {
	return exec.CommandContext(ctx, "kubectl", append([]string{"exec", "-i", "-n", workloadNamespace(ws),
		"deploy/" + ws.WorkloadName, "-c", container, "--"}, command...)...)
}

// verifySidecars reads the markers the init container and the sidecar
// leave on the shared volume, from each container of the Deployment's pod.
func verifySidecars(t *testing.T, ws workspaceInfo, _ sessionInfo) {
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	for _, c := range []struct{ container, file string }{
		{"desktop", "/shared/init-ran"},        // init ran + volume mounted in desktop
		{"helper", "/shared/sidecar-saw-init"}, // sidecar runs and saw the init marker
	} {
		// Pod Ready only needs the desktop up: the sidecar's cp may lag.
		var out []byte
		var err error
		for attempt := 0; attempt < 10; attempt++ {
			out, err = kubectlExec(ctx, ws, c.container, "cat", c.file).CombinedOutput()
			if err == nil && strings.TrimSpace(string(out)) == "ok" {
				break
			}
			time.Sleep(time.Second)
		}
		if err != nil || strings.TrimSpace(string(out)) != "ok" {
			t.Fatalf("container %s: cat %s = %q, want \"ok\": %v", c.container, c.file, out, err)
		}
		t.Logf("container %s: %s = ok", c.container, c.file)
	}
}

// verifyAudioPort proves the PulseAudio port end-to-end with a one-shot
// probe pod in the platform namespace (where guacd runs — the workspace
// namespace's default-deny ingress policy only admits platform peers).
func verifyAudioPort(t *testing.T, ws workspaceInfo, _ sessionInfo) {
	platformNS := env("WAAS_SMOKE_PLATFORM_NAMESPACE", "waas")
	namespace := workloadNamespace(ws)
	host := fmt.Sprintf("%s.%s.svc.cluster.local", ws.WorkloadName, namespace)
	probe := fmt.Sprintf("waas-smoke-audio-%d", time.Now().UnixNano()%100000)
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Minute)
	defer cancel()
	out, err := exec.CommandContext(ctx, "kubectl", "run", probe,
		"-n", platformNS,
		"--rm", "-i", "--restart=Never", "--image=busybox:1.36", "--",
		"nc", "-z", "-w", "5", host, "4713").CombinedOutput()
	if err != nil {
		t.Fatalf("audio port %s:4713 not reachable from the platform namespace: %v\n%s", host, err, out)
	}
	t.Logf("audio port %s:4713 reachable from the platform namespace: the port path only, no sound was played or heard", host)
}

// smokeTemplate is the slice of a workspace template the smoke flow
// selects on.
type smokeTemplate struct {
	Name      string `json:"name"`
	Protocols []struct {
		Name            string `json:"name"`
		Default         bool   `json:"default"`
		ExposeAudioPort bool   `json:"exposeAudioPort"`
		Agent           *struct {
			Enabled *bool `json:"enabled"`
		} `json:"agent"`
	} `json:"protocols"`
	WorkloadSpec struct {
		Sidecars       []json.RawMessage `json:"sidecars"`
		InitContainers []json.RawMessage `json:"initContainers"`
	} `json:"workloadSpec"`
}

func (c *client) listTemplates() []smokeTemplate {
	var templates []smokeTemplate
	c.do("GET", "/api/v1/workspace-templates", nil, &templates)
	return templates
}

// firstVNCTemplate returns the first template with a vnc protocol for which
// match holds, or "".
func (c *client) firstVNCTemplate(match func(smokeTemplate) bool) string {
	for _, tpl := range c.listTemplates() {
		for _, p := range tpl.Protocols {
			if p.Name == "vnc" && match(tpl) {
				return tpl.Name
			}
		}
	}
	return ""
}

// audioTemplate returns the first vnc template exposing the PulseAudio
// port, or "".
func (c *client) audioTemplate() string {
	return c.firstVNCTemplate(func(tpl smokeTemplate) bool {
		for _, p := range tpl.Protocols {
			if p.Name == "vnc" && p.ExposeAudioPort {
				return true
			}
		}
		return false
	})
}

// filesTemplate returns the first vnc template whose vnc entry declares
// the waas-agent (and leaves it enabled), or "".
func (c *client) filesTemplate() string {
	return c.firstVNCTemplate(func(tpl smokeTemplate) bool {
		for _, p := range tpl.Protocols {
			if p.Name == "vnc" && p.Agent != nil && (p.Agent.Enabled == nil || *p.Agent.Enabled) {
				return true
			}
		}
		return false
	})
}

// sidecarsTemplate returns the first vnc template declaring both sidecars
// and init containers, or "".
func (c *client) sidecarsTemplate() string {
	return c.firstVNCTemplate(func(tpl smokeTemplate) bool {
		return len(tpl.WorkloadSpec.Sidecars) > 0 && len(tpl.WorkloadSpec.InitContainers) > 0
	})
}

// workloadNamespace is where the workspace's workloads landed, falling back
// to the platform namespace when the projection carries none.
func workloadNamespace(ws workspaceInfo) string {
	if ws.Namespace != "" {
		return ws.Namespace
	}
	return env("WAAS_SMOKE_PLATFORM_NAMESPACE", "waas")
}

// workspaceInfo is the slice of the workspace projection the smoke flow
// needs: identity, lifecycle, and where the workloads landed (the
// audio-port probe dials the Service by its in-cluster DNS name).
type workspaceInfo struct {
	ID           string `json:"id"`
	Name         string `json:"name"`
	Phase        string `json:"phase"`
	Namespace    string `json:"namespace"`
	WorkloadName string `json:"workloadName"`
}

// sessionInfo is what /connect answers: the session and its token.
type sessionInfo struct {
	SessionID       string `json:"sessionId"`
	ConnectionToken string `json:"connectionToken"`
	Protocol        string `json:"protocol"`
	// DesktopsHost is set when the deployment serves the kasmvnc and
	// selkies pages on a hostname of their own (the chart's desktops.host).
	DesktopsHost string `json:"desktopsHost"`
	// close ends the session, where the smoke test still holds its stream.
	close func()
	// stream is that stream, on the guacd protocols.
	stream *guacdStream
}

// connectOnce runs the full lifecycle for one protocol: create → ready →
// connect → real guacd session → extra checks (session still up) → delete.
func (c *client) connectOnce(t *testing.T, template, protocol string, checks ...func(*testing.T, workspaceInfo, sessionInfo)) {
	name := fmt.Sprintf("smoke %s %d", protocol, time.Now().UnixNano()%100000)
	var ws workspaceInfo
	c.do("POST", "/api/v1/workspaces", map[string]any{
		"templateRef": template,
		"displayName": name,
	}, &ws)
	// keepVolume=false: retained homes count against the caller's storage
	// quota, so a keep-by-default here makes runs poison each other (and
	// the next protocol in THIS run). Retention has its own coverage.
	defer c.do("DELETE", "/api/v1/workspaces/"+ws.ID+"?keepVolume=false", nil, nil)

	t.Logf("workspace %s created from template %s", ws.ID, template)
	c.waitPhase(t, &ws, "Running")

	conn := c.openSession(t, ws, protocol)
	// Closing the tunnel ends the session: hold it until the checks ran.
	defer conn.close()
	for _, check := range checks {
		check(t, ws, conn)
	}
}

// waitPhase polls the workspace until it reports the phase. Waiting for
// Running, it does what the portal does on open-desktop with a workspace
// that is down (paused, or created outside its template's office hours):
// resume once and wait.
func (c *client) waitPhase(t *testing.T, ws *workspaceInfo, want string) {
	t.Helper()
	deadline := time.Now().Add(readinessTimeout())
	resumed := false
	for ws.Phase != want {
		if time.Now().After(deadline) {
			t.Fatalf("workspace %s not %s after %s, last phase %q", ws.ID, want, readinessTimeout(), ws.Phase)
		}
		if want == "Running" && !resumed && (ws.Phase == "Stopped" || ws.Phase == "Paused") {
			c.do("POST", "/api/v1/workspaces/"+ws.ID+"/resume", nil, nil)
			resumed = true
		}
		time.Sleep(3 * time.Second)
		c.do("GET", "/api/v1/workspaces/"+ws.ID, nil, ws)
	}
}

// openSession connects to a running workspace and proves the session real.
func (c *client) openSession(t *testing.T, ws workspaceInfo, protocol string) sessionInfo {
	t.Helper()
	conn := sessionInfo{close: func() {}}
	c.do("POST", "/api/v1/workspaces/"+ws.ID+"/connect", map[string]any{"protocol": protocol}, &conn)
	if conn.Protocol != protocol {
		t.Fatalf("connect negotiated %q, wanted %q", conn.Protocol, protocol)
	}

	switch protocol {
	case "kasmvnc":
		// kasmvnc bypasses guacd: the proof is the KasmVNC RFB banner
		// through wwt's reverse proxy.
		if err := establishKasmSession(c.desktopsBase(t, conn), conn.SessionID, conn.ConnectionToken); err != nil {
			t.Fatalf("kasmvnc session via wwt failed: %v", err)
		}
		t.Log("kasmvnc session established through wwt")
	case "selkies":
		// selkies bypasses guacd too: the proof is its client page and
		// its WebSocket handshake through wwt's reverse proxy.
		if err := establishSelkiesSession(c.desktopsBase(t, conn), conn.SessionID, conn.ConnectionToken); err != nil {
			t.Fatalf("selkies session via wwt failed: %v", err)
		}
		t.Log("selkies session established through wwt")
	default:
		sock, err := establishSession(c.base, conn.ConnectionToken)
		if err != nil {
			t.Fatalf("%s session via guacd failed: %v", protocol, err)
		}
		conn.stream = newGuacdStream(sock)
		conn.close = func() { sock.Close() }
		t.Logf("%s session established through guacd", protocol)
	}
	return conn
}

// reopen closes the session and connects again: the gateway applies the
// policy as it is from there on.
func (c *client) reopen(t *testing.T, ws workspaceInfo, conn sessionInfo) sessionInfo {
	t.Helper()
	conn.close()
	conn = c.openSession(t, ws, conn.Protocol)
	t.Cleanup(conn.close)
	return conn
}

// desktopsBase is the base URL the session's pages are served at: c.base on
// one hostname. On two, the desktops' hostname with the portal's scheme and
// port (what the portal builds), once the split is proven to hold at the
// ingress: no desktop page on the portal's hostname, no API on the
// desktops', and the API refusing a cookie-borne request that comes from
// the desktops' origin.
func (c *client) desktopsBase(t *testing.T, conn sessionInfo) string {
	if conn.DesktopsHost == "" {
		t.Logf("one hostname: %s pages on the portal's, no hostname split to check", conn.Protocol)
		return c.base
	}
	u, err := url.Parse(c.base)
	if err != nil {
		t.Fatal(err)
	}
	desktops := *u
	desktops.Host = conn.DesktopsHost
	if port := u.Port(); port != "" {
		desktops.Host += ":" + port
	}
	base := desktops.String()

	const api = "/api/v1/workspace-templates"
	session := fmt.Sprintf("/p/%s/%s/", conn.Protocol, conn.SessionID)
	query := "?token=" + url.QueryEscape(conn.ConnectionToken)
	page, frame := session+query, session+"waas/frame"+query
	bearer := http.Header{"Authorization": {"Bearer " + c.token}}
	// A cookie-borne request of that origin, with Fetch Metadata over
	// https only, as browsers do.
	// The session cookie bears the `__Host-` prefix over https.
	fromPage := func(origin, site string) http.Header {
		h := http.Header{"Cookie": {"waas_session=" + c.token}, "Origin": {origin}}
		if u.Scheme == "https" {
			h = http.Header{"Cookie": {"__Host-waas_session=" + c.token}, "Origin": {origin}, "Sec-Fetch-Site": {site}}
		}
		return h
	}
	for _, probe := range []struct {
		what, url string
		header    http.Header
		want      int
	}{
		{"the desktop page on the portal's hostname", c.base + page, nil, http.StatusNotFound},
		{"the wrapper page on the portal's hostname", c.base + frame, nil, http.StatusNotFound},
		{"the wrapper page on the desktops' hostname", base + frame, nil, http.StatusOK},
		{"the API on the desktops' hostname", base + api, bearer, http.StatusNotFound},
		// The control: the same cookie-borne call from the portal's own
		// origin is served, so the refusals around it are the hostnames'
		// doing.
		{"the API called from the portal's origin", c.base + api, fromPage(u.Scheme+"://"+u.Host, "same-origin"), http.StatusOK},
		// The desktops' origin is not the API's.
		{"the API called from the desktops' origin", c.base + api, fromPage(base, "same-site"), http.StatusUnauthorized},
	} {
		req, err := http.NewRequest(http.MethodGet, probe.url, nil)
		if err != nil {
			t.Fatal(err)
		}
		req.Header = probe.header.Clone()
		resp, err := c.http.Do(req)
		if err != nil {
			t.Fatalf("%s: %v", probe.what, withoutURL(err))
		}
		resp.Body.Close()
		if resp.StatusCode != probe.want {
			t.Fatalf("%s: status %d, want %d", probe.what, resp.StatusCode, probe.want)
		}
	}
	t.Logf("two hostnames: %s pages on %s, refused on the portal's; API refused there and from there", conn.Protocol, conn.DesktopsHost)
	return base
}

// establishSession opens the wwt WebSocket and reads the guacd stream
// until the desktop is proven up. wwt only upgrades after ITS handshake
// with guacd succeeded, but guacd dials the desktop asynchronously after
// "ready" — so an open socket is not success. Success is the first "sync"
// (the protocol client completed its own connection and flushed a frame);
// failure is an "error"/"disconnect" instruction or the stream closing.
// On success the open stream is returned for the caller to close.
func establishSession(base, token string) (*websocket.Conn, error) {
	u, err := url.Parse(base)
	if err != nil {
		return nil, err
	}
	scheme := "ws"
	if u.Scheme == "https" {
		scheme = "wss"
	}
	wsURL := fmt.Sprintf("%s://%s/ws?token=%s&width=1280&height=800&dpi=96", scheme, u.Host, url.QueryEscape(token))
	dialer := websocket.Dialer{Subprotocols: []string{"guacamole"}, HandshakeTimeout: 15 * time.Second}
	sock, resp, err := dialer.Dial(wsURL, nil)
	if err != nil {
		if resp != nil {
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return nil, fmt.Errorf("websocket dial: %w (status %d: %s)", err, resp.StatusCode, strings.TrimSpace(string(body)))
		}
		return nil, fmt.Errorf("websocket dial: %w", err)
	}
	up := false
	defer func() {
		if !up {
			sock.Close()
		}
	}()

	deadline := time.Now().Add(20 * time.Second)
	for {
		sock.SetReadDeadline(deadline)
		_, message, err := sock.ReadMessage()
		if err != nil {
			return nil, fmt.Errorf("stream closed before the desktop came up: %w", err)
		}
		instructions, err := parseInstructions(string(message))
		if err != nil {
			return nil, err
		}
		for _, ins := range instructions {
			switch ins.opcode {
			case "sync":
				up = true
				return sock, nil // desktop reached: protocol client is streaming
			case "error", "disconnect":
				return nil, fmt.Errorf("guacd refused the session: %s %v", ins.opcode, ins.args)
			}
		}
	}
}

type instruction struct {
	opcode string
	args   []string
}

// parseInstructions decodes Guacamole wire format: comma-separated
// length-prefixed elements, semicolon-terminated instructions
// ("4.sync,8.12345678;"). Lengths count Unicode code points, and element
// VALUES may contain commas or semicolons — splitting on separators would
// corrupt, so this walks the length prefixes.
func parseInstructions(s string) ([]instruction, error) {
	runes := []rune(s)
	var out []instruction
	var current instruction
	i := 0
	for i < len(runes) {
		dot := -1
		for j := i; j < len(runes); j++ {
			if runes[j] == '.' {
				dot = j
				break
			}
		}
		if dot == -1 {
			return nil, fmt.Errorf("malformed guacamole element at %d in %.80q", i, s)
		}
		var length int
		if _, err := fmt.Sscanf(string(runes[i:dot]), "%d", &length); err != nil {
			return nil, fmt.Errorf("bad element length %q: %w", string(runes[i:dot]), err)
		}
		end := dot + 1 + length
		if end >= len(runes) {
			return nil, fmt.Errorf("truncated guacamole element at %d in %.80q", i, s)
		}
		value := string(runes[dot+1 : end])
		if current.opcode == "" && len(current.args) == 0 {
			current.opcode = value
		} else {
			current.args = append(current.args, value)
		}
		switch runes[end] {
		case ',':
		case ';':
			out = append(out, current)
			current = instruction{}
		default:
			return nil, fmt.Errorf("bad element terminator %q at %d", runes[end], end)
		}
		i = end + 1
	}
	return out, nil
}

func readinessTimeout() time.Duration {
	if v := os.Getenv("WAAS_SMOKE_READY_TIMEOUT"); v != "" {
		if d, err := time.ParseDuration(v); err == nil {
			return d
		}
	}
	return 5 * time.Minute
}

func (c *client) login(user, password string) {
	var res struct {
		AccessToken string `json:"accessToken"`
	}
	c.do("POST", "/api/v1/auth/login", map[string]any{"username": user, "password": password}, &res)
	c.token = res.AccessToken
}

// templatesByProtocol maps each served protocol onto the first template
// declaring it, preferring templates whose DEFAULT protocol matches (a
// template listing vnc as a fallback should not shadow the vnc-first one).
func (c *client) templatesByProtocol() map[string]string {
	out := map[string]string{}
	preferred := map[string]bool{}
	for _, tpl := range c.listTemplates() {
		for _, p := range tpl.Protocols {
			if _, taken := out[p.Name]; !taken || (p.Default && !preferred[p.Name]) {
				out[p.Name] = tpl.Name
				preferred[p.Name] = p.Default
			}
		}
	}
	return out
}

// do performs an authenticated API call, failing the test on any error;
// the response's "data" envelope is decoded into out when non-nil.
func (c *client) do(method, path string, body any, out any) {
	c.t.Helper()
	status, raw := c.send(method, path, body)
	if status < 200 || status > 299 {
		c.t.Fatalf("%s %s: status %d: %s", method, path, status, strings.TrimSpace(string(raw)))
	}
	if out == nil {
		return
	}
	var envelope struct {
		Data json.RawMessage `json:"data"`
	}
	if err := json.Unmarshal(raw, &envelope); err != nil || envelope.Data == nil {
		c.t.Fatalf("%s %s: unexpected response shape: %.200s", method, path, raw)
	}
	if err := json.Unmarshal(envelope.Data, out); err != nil {
		c.t.Fatalf("%s %s: decoding data: %v", method, path, err)
	}
}

// send performs an authenticated API call and returns its status and body.
func (c *client) send(method, path string, body any) (int, []byte) {
	c.t.Helper()
	status, raw, err := c.trySend(method, path, body)
	if err != nil {
		c.t.Fatalf("%s %s: %v", method, path, err)
	}
	return status, raw
}

// trySend is send for a caller that retries: it returns the transport's error.
func (c *client) trySend(method, path string, body any) (int, []byte, error) {
	c.t.Helper()
	var payload io.Reader
	if body != nil {
		raw, err := json.Marshal(body)
		if err != nil {
			c.t.Fatal(err)
		}
		payload = bytes.NewReader(raw)
	}
	req, err := http.NewRequest(method, c.base+path, payload)
	if err != nil {
		c.t.Fatal(err)
	}
	if body != nil {
		req.Header.Set("Content-Type", "application/json")
	}
	if c.token != "" {
		req.Header.Set("Authorization", "Bearer "+c.token)
	}
	resp, err := c.http.Do(req)
	if err != nil {
		return 0, nil, err
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 1<<20))
	return resp.StatusCode, raw, nil
}

// establishKasmSession opens wwt's kasm reverse proxy and reads the
// KasmVNC WebSocket until the RFB banner proves the desktop is up.
// Browsers always send an Origin header on WebSocket requests and
// KasmVNC's handshake parser requires one — the dialer must too.
func establishKasmSession(base, sessionID, token string) error {
	u, err := url.Parse(base)
	if err != nil {
		return err
	}
	scheme := "ws"
	if u.Scheme == "https" {
		scheme = "wss"
	}
	wsURL := fmt.Sprintf("%s://%s/p/kasmvnc/%s/websockify?token=%s", scheme, u.Host, sessionID, url.QueryEscape(token))
	dialer := websocket.Dialer{Subprotocols: []string{"binary"}, HandshakeTimeout: 15 * time.Second}
	sock, resp, err := dialer.Dial(wsURL, http.Header{"Origin": {base}})
	if err != nil {
		if resp != nil {
			body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
			return fmt.Errorf("kasm websocket dial: %w (status %d: %s)", err, resp.StatusCode, strings.TrimSpace(string(body)))
		}
		return fmt.Errorf("kasm websocket dial: %w", err)
	}
	defer sock.Close()

	sock.SetReadDeadline(time.Now().Add(20 * time.Second))
	_, message, err := sock.ReadMessage()
	if err != nil {
		return fmt.Errorf("stream closed before the desktop came up: %w", err)
	}
	if !bytes.HasPrefix(message, []byte("RFB ")) {
		return fmt.Errorf("expected the KasmVNC RFB banner, got %q", message)
	}
	return nil
}

// establishSelkiesSession loads the Selkies client through wwt's selkies
// reverse proxy (an HTML page: wwt stripped the session prefix and Selkies
// accepted the injected Basic pair), then opens the client's WebSocket
// and expects the upgrade to be accepted. Selkies only speaks once its
// client did, so the accepted handshake is the proof, not a first frame.
func establishSelkiesSession(base, sessionID, token string) error {
	u, err := url.Parse(base)
	if err != nil {
		return err
	}
	session := fmt.Sprintf("%s/p/selkies/%s/", u.Host, sessionID)
	query := "?token=" + url.QueryEscape(token)
	resp, err := http.Get(u.Scheme + "://" + session + query)
	if err != nil {
		return fmt.Errorf("selkies client page: %w", withoutURL(err))
	}
	body, _ := io.ReadAll(io.LimitReader(resp.Body, 512))
	resp.Body.Close()
	if resp.StatusCode != http.StatusOK || !strings.HasPrefix(resp.Header.Get("Content-Type"), "text/html") {
		return fmt.Errorf("selkies client page: status %d, content type %q: %s", resp.StatusCode, resp.Header.Get("Content-Type"), strings.TrimSpace(string(body)))
	}

	scheme := "ws"
	if u.Scheme == "https" {
		scheme = "wss"
	}
	dialer := websocket.Dialer{HandshakeTimeout: 15 * time.Second}
	sock, wsResp, err := dialer.Dial(scheme+"://"+session+"api/websockets"+query, http.Header{"Origin": {base}})
	if err != nil {
		if wsResp != nil {
			body, _ := io.ReadAll(io.LimitReader(wsResp.Body, 512))
			return fmt.Errorf("selkies websocket dial: %w (status %d: %s)", err, wsResp.StatusCode, strings.TrimSpace(string(body)))
		}
		return fmt.Errorf("selkies websocket dial: %w", err)
	}
	return sock.Close()
}
