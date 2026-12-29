package smoke

// The vnc capability checks. As for KasmVNC, a denial is tested as a user and
// under a policy of the test's own (governed).

import (
	"bytes"
	"context"
	"encoding/base64"
	"fmt"
	"os/exec"
	"slices"
	"strings"
	"sync"
	"testing"
	"time"

	"github.com/gorilla/websocket"
)

// showWindow is how long a copy is given to reach the stream. The
// granted one arriving within it is what makes the denied one's absence count.
const showWindow = 6 * time.Second

// File transfer on vnc (protocols[].agent): the session's files are
// served by the waas-agent sidecar through wwt's /p/agent/ route, a
// path the guacd stream proves nothing about (ingress route, Service
// port, NetworkPolicy, the sidecar's credential).
func checkVNCFiles(c *client, t *testing.T) {
	if !c.admin() {
		t.Log("denials not checked: WAAS_SMOKE_USER is not an admin")
		c.connectOnce(t, c.filesTemplateOrSkip(t, "vnc"), "vnc", c.verifyFiles)
		return
	}
	c.verifyFileGrants(t, "vnc")
}

func checkVNCUploadLimit(c *client, t *testing.T) {
	c.verifyUploadLimit(t, "vnc")
}

func (c *client) filesTemplateOrSkip(t *testing.T, protocol string) string {
	t.Helper()
	if protocol == "kasmvnc" {
		return c.kasmTemplate()
	}
	tpl := c.filesTemplate()
	if tpl == "" {
		t.Skip("no vnc template declares the waas-agent — seed ubuntu-xfce (hack/dev/templates-dev.yaml) to cover it")
	}
	return tpl
}

// Audio port path (exposeAudioPort): "the session is up" proves
// nothing about the PulseAudio port — guacd dials it separately, and
// a Service missing the port fails silently (no audio, session fine).
// So once the VNC session is live, dial <service>:4713 from the
// platform namespace: exactly guacd's path, NetworkPolicy included.
// Then follow a sound from the desktop to the browser's WebSocket, with
// playback granted, and expect none without the grant: the template sets
// enable-audio, so only the gateway can have switched it off.
func checkVNCAudio(c *client, t *testing.T) {
	tpl := c.audioTemplate()
	if tpl == "" {
		t.Skip("no template exposes the audio port — seed ubuntu-firefox (hack/dev/templates-dev.yaml) to cover it")
	}
	if _, err := exec.LookPath("kubectl"); err != nil {
		t.Skip("kubectl not in PATH — the audio port is ClusterIP-only and needs an in-cluster probe")
	}
	if !c.admin() {
		t.Log("sound and denial not checked: WAAS_SMOKE_USER is not an admin")
		c.connectOnce(t, tpl, "vnc", verifyAudioPort)
		return
	}
	user, setPolicy := c.governed(t, map[string]any{"audio": map[string]any{"playback": true}})
	user.connectOnce(t, tpl, "vnc", func(t *testing.T, ws workspaceInfo, conn sessionInfo) {
		verifyAudioPort(t, ws, conn)
		if !heardOnStream(t, ws, conn.stream) {
			t.Fatal("playback granted: the desktop's sound did not reach the session's stream")
		}
		t.Log("playback granted: a sound played in the desktop reached the session's stream")

		setPolicy(map[string]any{})
		conn = user.reopen(t, ws, conn)
		if heardOnStream(t, ws, conn.stream) {
			t.Fatal("playback denied: the desktop's sound reached the session's stream")
		}
		t.Log("playback denied: the same sound did not reach the session's stream")
	})
}

// heardOnStream plays a sound in the desktop and looks for it on the guacd
// stream, where audio/L16 is raw PCM.
func heardOnStream(t *testing.T, ws workspaceInfo, stream *guacdStream) bool {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 20*time.Second)
	defer cancel()
	// guacd's own rate, which is the desktop sink's: resampled, the marker
	// would not come out as it went in.
	play, out := startMarker(ctx, t, ws, 44100, "--server=tcp:localhost:4713")
	// The stream keeps what it receives meanwhile: the window is the margin
	// after the sound's end, however late it started.
	if err := play.Wait(); err != nil {
		t.Fatalf("pacat: %v: %s", err, out.Bytes())
	}
	return await(t, stream, 2*time.Second, func(ins instruction) bool {
		return ins.opcode == "blob" && hasMarker(blobData(t, ins))
	})
}

// Clipboard: copy alone, then paste alone, so a mix-up of the two directions
// shows. Each is followed between the desktop's X selection and the session's
// stream; the browser's own clipboard is out of reach here.
func checkVNCClipboard(c *client, t *testing.T) {
	kubectlOrSkip(t)
	user, setPolicy := c.governed(t, map[string]any{"clipboard": map[string]any{"copyFromWorkspace": true, "pasteToWorkspace": false}})
	user.connectOnce(t, user.templatesByProtocol()["vnc"], "vnc", func(t *testing.T, ws workspaceInfo, conn sessionInfo) {
		selectionToolsOrFail(t, ws)
		const copied, pasted = "waas smoke copied", "waas smoke pasted"
		copyInDesktop(t, ws, copied)
		if !await(t, conn.stream, showWindow, clipboardText(t, copied)) {
			t.Fatal("copy granted: the desktop's selection did not reach the session's stream")
		}
		paste(t, conn.stream, pasted)
		if !await(t, conn.stream, 15*time.Second, func(ins instruction) bool {
			return ins.opcode == "ack" && slices.Equal(ins.args, []string{pasteStream, "clipboard disabled by policy", "771"})
		}) {
			t.Fatal("paste denied: the gateway did not refuse it")
		}
		// Long enough for a paste that got through to replace the selection.
		time.Sleep(2 * time.Second)
		if got := desktopSelection(t, ws); got != copied {
			t.Fatalf("paste denied: the desktop's selection is %q, want %q still", got, copied)
		}
		t.Log("copy granted, paste denied: the copy reached the stream, the paste was refused (771) and left the selection alone")

		setPolicy(map[string]any{"clipboard": map[string]any{"copyFromWorkspace": false, "pasteToWorkspace": true}})
		conn = user.reopen(t, ws, conn)
		// guacd acknowledges no paste: the selection is the proof.
		paste(t, conn.stream, pasted)
		deadline := time.Now().Add(10 * time.Second)
		for got := desktopSelection(t, ws); got != pasted; got = desktopSelection(t, ws) {
			if time.Now().After(deadline) {
				t.Fatalf("paste granted: the desktop's selection is %q, want %q", got, pasted)
			}
			time.Sleep(500 * time.Millisecond)
		}
		const secret = "waas smoke denied copy"
		copyInDesktop(t, ws, secret)
		if await(t, conn.stream, showWindow, func(ins instruction) bool { return ins.opcode == "clipboard" }) {
			t.Fatal("copy denied: the session's stream carried a clipboard")
		}
		t.Log("copy denied, paste granted: the paste became the desktop's selection, the copy did not reach the stream")
	})
}

// clipboardText matches the end of a clipboard stream that carried want.
func clipboardText(t *testing.T, want string) func(instruction) bool {
	open := map[string][]byte{}
	return func(ins instruction) bool {
		if len(ins.args) == 0 {
			return false
		}
		id := ins.args[0]
		data, isClipboard := open[id]
		switch {
		case ins.opcode == "clipboard":
			open[id] = nil
		case isClipboard && ins.opcode == "blob":
			open[id] = append(data, blobData(t, ins)...)
		case isClipboard && ins.opcode == "end":
			delete(open, id)
			return string(data) == want
		}
		return false
	}
}

const pasteStream = "0"

// paste sends a text as the portal does, one instruction per message.
func paste(t *testing.T, stream *guacdStream, text string) {
	t.Helper()
	for _, ins := range []instruction{
		{"clipboard", []string{pasteStream, "text/plain"}},
		{"blob", []string{pasteStream, base64.StdEncoding.EncodeToString([]byte(text))}},
		{"end", []string{pasteStream}},
	} {
		if err := stream.send(ins); err != nil {
			t.Fatalf("sending %s: %v", ins.opcode, err)
		}
	}
}

// selectionScript owns the desktop's CLIPBOARD selection with the text of its
// argument until it is killed, or prints the selection without one. The
// images have no xclip; they all have python3 and GTK.
const selectionScript = `
import ctypes as c, sys
gtk, gdk = c.CDLL("libgtk-3.so.0"), c.CDLL("libgdk-3.so.0")
gdk.gdk_atom_intern.restype = gtk.gtk_clipboard_get.restype = c.c_void_p
gtk.gtk_clipboard_get.argtypes = gtk.gtk_clipboard_wait_for_text.argtypes = [c.c_void_p]
gtk.gtk_clipboard_wait_for_text.restype = c.c_char_p
gtk.gtk_clipboard_set_text.argtypes = [c.c_void_p, c.c_char_p, c.c_int]
if not gtk.gtk_init_check(None, None):
    sys.exit("cannot open the display")
board = gtk.gtk_clipboard_get(gdk.gdk_atom_intern(b"CLIPBOARD", 0))
if len(sys.argv) > 1:
    gtk.gtk_clipboard_set_text(board, sys.argv[1].encode(), -1)
    gtk.gtk_main()
sys.stdout.write((gtk.gtk_clipboard_wait_for_text(board) or b"").decode())
`

// selectionToolsOrFail names what selectionScript misses in the desktop.
func selectionToolsOrFail(t *testing.T, ws workspaceInfo) {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	if out, err := kubectlExec(ctx, ws, "desktop", "python3", "-c",
		`import ctypes; ctypes.CDLL("libgtk-3.so.0")`).CombinedOutput(); err != nil {
		t.Fatalf("the clipboard check needs python3 and GTK 3 (libgtk-3.so.0) in the desktop image: %v: %s", err, out)
	}
}

func selectionCommand(ctx context.Context, ws workspaceInfo, args ...string) *exec.Cmd {
	return kubectlExec(ctx, ws, "desktop", append([]string{"sh", "-c",
		`XAUTHORITY="$WAAS_RUNTIME_DIR/Xauthority" exec timeout 60 python3 -c "$0" "$@"`, selectionScript}, args...)...)
}

func desktopSelection(t *testing.T, ws workspaceInfo) string {
	t.Helper()
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	var stderr bytes.Buffer
	cmd := selectionCommand(ctx, ws)
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		t.Fatalf("reading the desktop's selection: %v: %s", err, stderr.Bytes())
	}
	return string(out)
}

// copyInDesktop makes text the desktop's selection, as an application that
// copies does, and returns once the desktop's other clients read it.
func copyInDesktop(t *testing.T, ws workspaceInfo, text string) {
	t.Helper()
	ctx, cancel := context.WithCancel(context.Background())
	var out bytes.Buffer
	owner := selectionCommand(ctx, ws, text)
	owner.Stdout, owner.Stderr = &out, &out
	if err := owner.Start(); err != nil {
		cancel()
		t.Fatal(err)
	}
	t.Cleanup(func() {
		cancel()
		owner.Wait()
	})
	deadline := time.Now().Add(10 * time.Second)
	for desktopSelection(t, ws) != text {
		if time.Now().After(deadline) {
			cancel()
			owner.Wait()
			t.Fatalf("the desktop's selection did not become %q: %s", text, out.Bytes())
		}
		time.Sleep(500 * time.Millisecond)
	}
}

func blobData(t *testing.T, ins instruction) []byte {
	t.Helper()
	if len(ins.args) != 2 {
		t.Fatalf("blob with %d arguments", len(ins.args))
	}
	data, err := base64.StdEncoding.DecodeString(ins.args[1])
	if err != nil {
		t.Fatalf("blob: %v", err)
	}
	return data
}

// guacdStream is a session's stream, read in the background from the start:
// guacd drops a client that stays silent for 15 s, whatever the test is busy
// with.
type guacdStream struct {
	sock *websocket.Conn
	// mu guards the writes to sock and the fields below.
	mu sync.Mutex
	// received holds what await has not looked at yet.
	received []instruction
	last     time.Time
	err      error
}

func newGuacdStream(sock *websocket.Conn) *guacdStream {
	s := &guacdStream{sock: sock}
	go func() {
		var err error
		for err == nil {
			err = s.receive()
		}
		s.mu.Lock()
		defer s.mu.Unlock()
		s.err = err
	}()
	return s
}

// receive reads one message, sending guacd's syncs and keep-alives back.
func (s *guacdStream) receive() error {
	s.sock.SetReadDeadline(time.Now().Add(20 * time.Second))
	_, message, err := s.sock.ReadMessage()
	if err != nil {
		return err
	}
	instructions, err := parseInstructions(string(message))
	if err != nil {
		return err
	}
	s.mu.Lock()
	s.received = append(s.received, instructions...)
	s.last = time.Now()
	s.mu.Unlock()
	for _, ins := range instructions {
		switch ins.opcode {
		case "sync", "nop":
			if err := s.send(ins); err != nil {
				return err
			}
		case "error", "disconnect":
			return fmt.Errorf("guacd ended the session: %s %v", ins.opcode, ins.args)
		}
	}
	return nil
}

func (s *guacdStream) send(ins instruction) error {
	var elements []string
	for _, e := range slices.Concat([]string{ins.opcode}, ins.args) {
		elements = append(elements, fmt.Sprintf("%d.%s", len([]rune(e)), e))
	}
	s.mu.Lock()
	defer s.mu.Unlock()
	return s.sock.WriteMessage(websocket.TextMessage, []byte(strings.Join(elements, ",")+";"))
}

// await looks for an instruction that matches in what the stream received
// since the last match, then in what it receives within the window. False
// when none did: the stream still ran after the window, a stream that ends
// fails the test.
func await(t *testing.T, stream *guacdStream, window time.Duration, match func(instruction) bool) bool {
	t.Helper()
	end := time.Now().Add(window)
	for {
		stream.mu.Lock()
		received, last, err := stream.received, stream.last, stream.err
		stream.received = nil
		stream.mu.Unlock()
		for i, ins := range received {
			if match(ins) {
				stream.mu.Lock()
				stream.received = slices.Concat(received[i+1:], stream.received)
				stream.mu.Unlock()
				return true
			}
		}
		if err != nil {
			t.Fatalf("the session's stream ended: %v", err)
		}
		if last.After(end) {
			return false
		}
		time.Sleep(50 * time.Millisecond)
	}
}
