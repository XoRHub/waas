package smoke

// The KasmVNC capability checks, and what the vnc ones share with them. Each
// runs as a user of its own, governed by a policy of its own (governed), so
// that a denial is tested without touching an account or a policy of the
// deployment.

import (
	"bytes"
	"context"
	"crypto/rand"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/url"
	"os/exec"
	"path/filepath"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"

	"github.com/xorhub/waas/shared/waasagent"
)

// governed creates a user and the policy that governs them, with these rules
// and no limit. It returns a client logged in as that user, and the function
// that replaces the policy's rules: the gateway applies them from the next
// connect on, the desktop's own configuration from the next resume on. Both
// are deleted when the test ends, failed or not. Skips when the smoke user is
// not an admin.
func (c *client) governed(t *testing.T, rules map[string]any) (*client, func(map[string]any)) {
	t.Helper()
	c.adminOrSkip(t)
	name := fmt.Sprintf("smoke-%d", time.Now().UnixNano())
	password := rand.Text()
	var user struct {
		ID string `json:"id"`
	}
	c.do("POST", "/api/v1/users", map[string]any{"username": name, "password": password, "role": "user"}, &user)
	policy := "/api/v1/admin/policies/" + name
	t.Cleanup(func() {
		for _, left := range []struct{ kind, path string }{{"user", "/api/v1/users/" + user.ID}, {"policy", policy}} {
			deadline := time.Now().Add(readinessTimeout())
			for {
				status, raw, err := c.trySend("DELETE", left.path, nil)
				// 404: a try whose answer was lost deleted it.
				if status == http.StatusNoContent || status == http.StatusNotFound {
					break
				}
				// A user is refused (409) until the workspace's deletion is over.
				if (err == nil && status != http.StatusConflict) || time.Now().After(deadline) {
					t.Errorf("%s %s left behind: status %d: %s (%v)", left.kind, name, status, raw, err)
					break
				}
				time.Sleep(2 * time.Second)
			}
		}
	})
	setPolicy := func(rules map[string]any) {
		t.Helper()
		body := maps.Clone(rules)
		// Above the convention for a per-user policy (1000+): this one wins.
		body["priority"] = 1_000_000
		body["subjects"] = []map[string]string{{"kind": "User", "name": name}}
		c.do("PUT", policy, body, nil)
	}
	setPolicy(rules)
	sub := *c
	sub.token = ""
	sub.login(name, password)
	sub.user = name
	return &sub, setPolicy
}

func (c *client) admin() bool {
	c.t.Helper()
	_, admin := c.openSessions("")
	return admin
}

func (c *client) adminOrSkip(t *testing.T) {
	t.Helper()
	if !c.admin() {
		t.Skip("WAAS_SMOKE_USER is not an admin: no user and policy of the test's own")
	}
}

func kubectlOrSkip(t *testing.T) {
	t.Helper()
	if _, err := exec.LookPath("kubectl"); err != nil {
		t.Skip("kubectl not in PATH — this check runs commands in the desktop pod")
	}
}

func (c *client) kasmTemplate() string { return c.templatesByProtocol()["kasmvnc"] }

func checkKasmFiles(c *client, t *testing.T) { c.verifyFileGrants(t, "kasmvnc") }

func checkKasmUploadLimit(c *client, t *testing.T) {
	c.verifyUploadLimit(t, "kasmvnc")
}

// verifyFileGrants: each direction granted alone, then none.
func (c *client) verifyFileGrants(t *testing.T, protocol string) {
	t.Helper()
	user, setPolicy := c.governed(t, map[string]any{"fileTransfer": map[string]any{"upload": true}})
	user.connectOnce(t, user.filesTemplateOrSkip(t, protocol), protocol, func(t *testing.T, ws workspaceInfo, conn sessionInfo) {
		content := []byte("waas smoke " + conn.SessionID + "\n\x00\xff")
		name := user.uploadFile(t, conn, content)
		path := waasagent.DefaultUploadDir + "/" + name
		if !slices.Contains(user.uploads(t, conn), name) {
			t.Fatalf("%s is not in the listing of %s", name, waasagent.DefaultUploadDir)
		}
		user.wantAgent(t, conn, http.StatusForbidden, http.MethodGet, waasagent.PathDownload, path, nil)

		setPolicy(map[string]any{"fileTransfer": map[string]any{"download": true}})
		conn = user.reopen(t, ws, conn)
		if got := user.agentFiles(t, conn, http.MethodGet, waasagent.PathDownload, path, "", nil); !bytes.Equal(got, content) {
			t.Fatalf("downloaded %q, uploaded %q", got, content)
		}
		user.wantAgent(t, conn, http.StatusForbidden, http.MethodPost, waasagent.PathUpload, "", content)

		setPolicy(map[string]any{})
		conn = user.reopen(t, ws, conn)
		user.wantAgent(t, conn, http.StatusForbidden, http.MethodGet, waasagent.PathList, waasagent.DefaultUploadDir, nil)
		user.wantAgent(t, conn, http.StatusForbidden, http.MethodGet, waasagent.PathDownload, path, nil)
		user.wantAgent(t, conn, http.StatusForbidden, http.MethodPost, waasagent.PathUpload, "", content)
		t.Log("upload and download each served when granted, refused (403) when not")
	})
}

// verifyUploadLimit: a body over the policy's cap is refused whether or not it
// declares its length, and the same body goes through without a cap.
func (c *client) verifyUploadLimit(t *testing.T, protocol string) {
	t.Helper()
	grant := map[string]any{"upload": true, "download": true, "maxUploadBytes": 4096}
	user, setPolicy := c.governed(t, map[string]any{"fileTransfer": grant})
	user.connectOnce(t, user.filesTemplateOrSkip(t, protocol), protocol, func(t *testing.T, ws workspaceInfo, conn sessionInfo) {
		under, over := bytes.Repeat([]byte("u"), 1024), bytes.Repeat([]byte("o"), 8192)
		user.uploadFile(t, conn, under)
		stored := user.uploads(t, conn)

		user.wantAgent(t, conn, http.StatusRequestEntityTooLarge, http.MethodPost, waasagent.PathUpload, "", over)
		contentType, form := filesForm(t, over)
		// A reader net/http cannot size: the body goes out chunked.
		if status, raw := user.agentRequest(t, conn, http.MethodPost, waasagent.PathUpload, "", contentType, io.MultiReader(form)); status != http.StatusRequestEntityTooLarge {
			t.Fatalf("chunked upload over the limit: status %d, want 413: %.200s", status, raw)
		}
		// The agent removes the partial file after the refusal is answered.
		deadline := time.Now().Add(10 * time.Second)
		for now := user.uploads(t, conn); !slices.Equal(now, stored); now = user.uploads(t, conn) {
			if time.Now().After(deadline) {
				t.Fatalf("a refused upload left a file: %v, was %v", now, stored)
			}
			time.Sleep(500 * time.Millisecond)
		}

		delete(grant, "maxUploadBytes")
		setPolicy(map[string]any{"fileTransfer": grant})
		conn = user.reopen(t, ws, conn)
		user.uploadFile(t, conn, over)
		t.Log("4096-byte limit: 1 KiB stored, 8 KiB refused (413, declared and chunked); 8 KiB stored without the limit")
	})
}

// notGranted ends wwt's refusal of a route the policy does not grant: any
// other 403 proves nothing about the policy.
const notGranted = "is not enabled for this session"

// wantAgent calls one file route of the waas-agent, uploading content when
// there is some, and expects the status, a 403 being the policy's.
func (c *client) wantAgent(t *testing.T, conn sessionInfo, want int, method, route, path string, content []byte) {
	t.Helper()
	var contentType string
	var body io.Reader
	if content != nil {
		contentType, body = filesForm(t, content)
	}
	if status, raw := c.agentRequest(t, conn, method, route, path, contentType, body); status != want || (want == http.StatusForbidden && !bytes.Contains(raw, []byte(notGranted))) {
		t.Fatalf("%s %s: status %d, want %d: %.200s", method, route, status, want, raw)
	}
}

// pcmMarker is one sample (s16le) no silence or noise repeats: found in a
// row on the other side, it is the sound the test sent.
var pcmMarker = []byte{0x34, 0x12}

func hasMarker(pcm []byte) bool { return bytes.Contains(pcm, bytes.Repeat(pcmMarker, 200)) }

// Audio: each direction granted alone. Granted, the sound is followed between
// the desktop's PulseAudio defaults and the WebSocket the browser opens; what
// the browser plays or captures is out of reach here.
func checkKasmAudio(c *client, t *testing.T) {
	kubectlOrSkip(t)
	user, setPolicy := c.governed(t, map[string]any{"audio": map[string]any{"playback": true}})
	user.connectOnce(t, user.kasmTemplate(), "kasmvnc", func(t *testing.T, ws workspaceInfo, conn sessionInfo) {
		user.verifyPlayback(t, ws, conn)
		user.audioRefused(t, conn, waasagent.PathMic)

		setPolicy(map[string]any{"audio": map[string]any{"microphone": true}})
		conn = user.reopen(t, ws, conn)
		user.verifyMicrophone(t, ws, conn)
		user.audioRefused(t, conn, waasagent.PathAudio)
	})
}

// startMarker starts playing two seconds of pcmMarker in the desktop and
// returns the command to wait for and its output.
func startMarker(ctx context.Context, t *testing.T, ws workspaceInfo, rate int, options ...string) (*exec.Cmd, *bytes.Buffer) {
	t.Helper()
	play := kubectlExec(ctx, ws, "desktop", append([]string{"pacat", "--raw", "--format=s16le",
		fmt.Sprintf("--rate=%d", rate), fmt.Sprintf("--channels=%d", waasagent.AudioChannels)}, options...)...)
	var out bytes.Buffer
	play.Stdin = bytes.NewReader(bytes.Repeat(pcmMarker, 2*rate*waasagent.AudioChannels))
	play.Stdout, play.Stderr = &out, &out
	if err := play.Start(); err != nil {
		t.Fatal(err)
	}
	return play, &out
}

// verifyPlayback plays a sound in the desktop and reads it on /audio.
func (c *client) verifyPlayback(t *testing.T, ws workspaceInfo, conn sessionInfo) {
	t.Helper()
	sock, _, _, err := c.dialAgent(conn, waasagent.PathAudio)
	if err != nil {
		t.Fatalf("playback socket: %v", err)
	}
	defer sock.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	play, out := startMarker(ctx, t, ws, waasagent.AudioRate)
	sock.SetReadDeadline(time.Now().Add(20 * time.Second))
	heard := false
	for !heard && err == nil {
		var frame []byte
		_, frame, err = sock.ReadMessage()
		heard = hasMarker(frame)
	}
	playErr := play.Wait()
	if !heard || playErr != nil {
		t.Fatalf("the desktop's sound did not reach the playback socket: %v; pacat: %v: %s", err, playErr, out.Bytes())
	}
	t.Log("a sound played in the desktop reached the playback socket")
}

// verifyMicrophone sends a sound on /mic and records it in the desktop.
func (c *client) verifyMicrophone(t *testing.T, ws workspaceInfo, conn sessionInfo) {
	t.Helper()
	sock, _, _, err := c.dialAgent(conn, waasagent.PathMic)
	if err != nil {
		t.Fatalf("microphone socket: %v", err)
	}
	defer sock.Close()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	// timeout ends the recording: its exit status says nothing.
	record := kubectlExec(ctx, ws, "desktop", "timeout", "4", "parec", "--raw", "--format=s16le",
		fmt.Sprintf("--rate=%d", waasagent.AudioRate), fmt.Sprintf("--channels=%d", waasagent.MicChannels))
	var pcm, stderr bytes.Buffer
	record.Stdout, record.Stderr = &pcm, &stderr
	if err := record.Start(); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- record.Wait() }()
	frame := bytes.Repeat(pcmMarker, waasagent.AudioRate*waasagent.AudioFrameMillis/1000*waasagent.MicChannels)
	tick := time.NewTicker(waasagent.AudioFrameMillis * time.Millisecond)
	defer tick.Stop()
	for recording := true; recording; {
		select {
		case err = <-done:
			recording = false
		case <-tick.C:
			if err := sock.WriteMessage(websocket.BinaryMessage, frame); err != nil {
				t.Fatalf("microphone socket: %v", err)
			}
		}
	}
	if !hasMarker(pcm.Bytes()) {
		t.Fatalf("the microphone's sound is not in the %d bytes the desktop recorded: %v: %s", pcm.Len(), err, stderr.Bytes())
	}
	t.Log("a sound sent on the microphone socket was recorded in the desktop")
}

func (c *client) audioRefused(t *testing.T, conn sessionInfo, route string) {
	t.Helper()
	sock, status, raw, err := c.dialAgent(conn, route)
	if err == nil {
		sock.Close()
	}
	if status != http.StatusForbidden || !bytes.Contains(raw, []byte(notGranted)) {
		t.Fatalf("%s without its grant: status %d, want the policy's 403 (%v): %s", route, status, err, raw)
	}
	t.Logf("%s refused (403) without its grant", route)
}

// dialAgent opens one audio WebSocket of the waas-agent through wwt, from the
// portal's origin as the browser does. A refusal comes with its status and body.
func (c *client) dialAgent(conn sessionInfo, route string) (*websocket.Conn, int, []byte, error) {
	u := fmt.Sprintf("ws%s/p/agent/%s/waas%s?token=%s",
		strings.TrimPrefix(c.base, "http"), conn.SessionID, route, url.QueryEscape(conn.ConnectionToken))
	dialer := websocket.Dialer{HandshakeTimeout: 15 * time.Second}
	sock, resp, err := dialer.Dial(u, http.Header{"Origin": {c.base}})
	if resp == nil {
		return nil, 0, nil, errors.Join(err, errors.New("no answer"))
	}
	raw, _ := io.ReadAll(resp.Body)
	return sock, resp.StatusCode, raw, err
}

// kasmPolicies mirror each other: what one allows, the other denies. So two
// desktops read every config-enforced decision both ways, and a mix-up of the
// two clipboard directions shows.
var kasmPolicies = [2]map[string]any{
	{
		"clipboard":    map[string]any{"copyFromWorkspace": true, "pasteToWorkspace": false, "maxCopyBytes": 1111},
		"fileTransfer": map[string]any{"upload": true, "download": false},
		"watermark":    "waas smoke {user}",
	},
	{
		"clipboard":    map[string]any{"copyFromWorkspace": false, "pasteToWorkspace": true, "maxPasteBytes": 2222},
		"fileTransfer": map[string]any{"upload": false, "download": true},
	},
}

// kasmDesktop is what a desktop started with: Xvnc's command line, where
// vncserver put the kasmvnc.yaml it read (the image's defaults merged in),
// and the printer toggle of the container's env.
type kasmDesktop struct {
	owner   string
	xvnc    []string
	printer string
}

// kasmDesktops holds the desktops of kasmPolicies, started once for the four
// checks that read them.
type kasmDesktops struct {
	once sync.Once
	read []kasmDesktop
}

// kasmDesktops starts a workspace under the first policy, then pauses and
// resumes it under the second: the owner's policy is applied at resume.
func (c *client) kasmDesktops(t *testing.T) []kasmDesktop {
	t.Helper()
	// Before once: a skip inside it would fail the next checks.
	c.adminOrSkip(t)
	kubectlOrSkip(t)
	kube := kubeClientOrSkip(t)
	c.kasm.once.Do(func() {
		user, setPolicy := c.governed(t, kasmPolicies[0])
		user.connectOnce(t, user.kasmTemplate(), "kasmvnc", func(t *testing.T, ws workspaceInfo, _ sessionInfo) {
			first := readKasmDesktop(t, ws)
			first.owner = user.user
			setPolicy(kasmPolicies[1])
			user.pause(t, &ws, kube)
			user.waitPhase(t, &ws, "Running")
			user.openSession(t, ws, "kasmvnc")
			c.kasm.read = []kasmDesktop{first, readKasmDesktop(t, ws)}
		})
	})
	if c.kasm.read == nil {
		t.Fatal("the desktops' configuration was not read: see the first check that needed it")
	}
	return c.kasm.read
}

func readKasmDesktop(t *testing.T, ws workspaceInfo) kasmDesktop {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), time.Minute)
	defer cancel()
	read := func(script string) string {
		out, err := kubectlExec(ctx, ws, "desktop", "sh", "-c", script).Output()
		if err != nil {
			t.Fatalf("%s in the desktop: %v", script, err)
		}
		return string(out)
	}
	xvnc := strings.Split(read(`pid=$(pgrep -x Xvnc) && cat "/proc/$pid/cmdline"`), "\x00")
	if filepath.Base(xvnc[0]) != "Xvnc" {
		t.Fatalf("not Xvnc's command line: %q", xvnc)
	}
	return kasmDesktop{
		xvnc:    xvnc,
		printer: strings.TrimSpace(read("echo $KASM_SVC_PRINTER")),
	}
}

// xvncOption returns an option's value on an Xvnc command line, "" when it is
// absent. Both spellings exist (-Name value, -Name=value) and Xvnc keeps the
// last one.
func xvncOption(argv []string, name string) string {
	value := ""
	for i, arg := range argv {
		if v, ok := strings.CutPrefix(arg, "-"+name+"="); ok {
			value = v
		} else if arg == "-"+name && i+1 < len(argv) {
			value = argv[i+1]
		}
	}
	return value
}

func TestXvncOption(t *testing.T) {
	argv := []string{"Xvnc", ":1", "-SendCutText=1", "-Text", "a b", "-SendCutText", "0", "-Last"}
	for name, want := range map[string]string{"SendCutText": "0", "Text": "a b", "Last": "", "CutText": ""} {
		if got := xvncOption(argv, name); got != want {
			t.Errorf("%s = %q, want %q", name, got, want)
		}
	}
}

// wantXvnc expects an option's value on the desktop of each policy.
func (c *client) wantXvnc(t *testing.T, option string, want [2]string) {
	t.Helper()
	for i, desktop := range c.kasmDesktops(t) {
		if got := xvncOption(desktop.xvnc, option); got != want[i] {
			t.Errorf("policy %d: Xvnc runs with %s=%q, want %q", i+1, option, got, want[i])
		} else {
			t.Logf("policy %d: Xvnc runs with %s=%q", i+1, option, got)
		}
	}
}

func checkKasmClipboard(c *client, t *testing.T) {
	c.wantXvnc(t, "SendCutText", [2]string{"1", "0"})
	c.wantXvnc(t, "AcceptCutText", [2]string{"0", "1"})
	// Or the client turns a denied direction back on.
	c.wantXvnc(t, "IgnoreClientSettingsKasm", [2]string{"1", "1"})
}

// 0 is no limit.
func checkKasmClipboardLimit(c *client, t *testing.T) {
	c.wantXvnc(t, "DLP_ClipSendMax", [2]string{"1111", "0"})
	c.wantXvnc(t, "DLP_ClipAcceptMax", [2]string{"0", "2222"})
}

func checkKasmWatermark(c *client, t *testing.T) {
	c.wantXvnc(t, "DLP_WatermarkText", [2]string{"waas smoke " + c.kasmDesktops(t)[0].owner, ""})
}

func checkKasmPrinting(c *client, t *testing.T) {
	for i, want := range []string{"0", "1"} {
		if got := c.kasmDesktops(t)[i].printer; got != want {
			t.Errorf("policy %d: KASM_SVC_PRINTER=%q, want %q", i+1, got, want)
		}
	}
	// The relay the client's print jobs come out of.
	c.wantXvnc(t, "UnixRelay", [2]string{"", "printer:/tmp/printer"})
}
