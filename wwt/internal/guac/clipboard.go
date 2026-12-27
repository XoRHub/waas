package guac

import (
	"bufio"
	"bytes"
	"errors"
	"fmt"
	"strconv"
	"strings"
	"sync"
	"unicode/utf8"

	"github.com/xorhub/waas/shared/auth"
	"github.com/xorhub/waas/wwt/internal/metrics"
)

// StreamFilter enforces the connection token's grants on the live
// instruction stream, in both directions: the file-transfer one on
// guacd's SFTP (files.go), and the clipboard one:
//
//	copy  = remote → local  ("clipboard" streams sent by guacd)
//	paste = local  → remote ("clipboard" streams sent by the browser)
//
// The grant is the hard bound from the user's WorkspacePolicy; on top of
// it the user may toggle either direction off and on again mid-session
// (the overlay's live toggles) — but never beyond the grant.
//
// Blocking a direction means dropping the "clipboard" instruction AND the
// "blob"/"end" instructions of that stream (client and server allocate
// stream indices independently, so the two directions track their own
// index sets). A blocked paste stream is answered with an error "ack" so
// the browser-side writer aborts instead of waiting forever.
type StreamFilter struct {
	mu sync.Mutex

	grantCopy, grantPaste bool
	wantCopy, wantPaste   bool

	// files is the grant on guacd's own file transfer: the zero value
	// (nothing passes) on every session whose endpoint did not opt in.
	files auth.FileTransferGrant
	// uploads counts the bytes of each open client upload stream, kept
	// only under a size cap.
	uploads map[int]int64

	blockedServer map[int]bool // guacd→browser stream indices being dropped
	blockedClient map[int]bool // browser→guacd stream indices being dropped
}

// NewStreamFilter builds a filter from the token grants; the clipboard's
// user toggles start at the grant.
func NewStreamFilter(clipboard auth.ClipboardGrant, files auth.FileTransferGrant) *StreamFilter {
	return &StreamFilter{
		grantCopy: clipboard.Copy, grantPaste: clipboard.Paste,
		wantCopy: clipboard.Copy, wantPaste: clipboard.Paste,
		files:         files,
		uploads:       map[int]int64{},
		blockedServer: map[int]bool{},
		blockedClient: map[int]bool{},
	}
}

// SetCopy applies a user toggle, clamped to the grant, and reports the
// effective state.
func (f *StreamFilter) SetCopy(enabled bool) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.wantCopy = enabled && f.grantCopy
	return f.wantCopy
}

// SetPaste applies a user toggle, clamped to the grant, and reports the
// effective state.
func (f *StreamFilter) SetPaste(enabled bool) bool {
	f.mu.Lock()
	defer f.mu.Unlock()
	f.wantPaste = enabled && f.grantPaste
	return f.wantPaste
}

func (f *StreamFilter) copyBlocked() bool  { return !f.wantCopy }
func (f *StreamFilter) pasteBlocked() bool { return !f.wantPaste }

// clipboardOpcode is the opcode element every "clipboard" instruction
// starts with. Base64 blobs never contain '.' or ',', so image data cannot
// match it; a match inside some text argument only costs the slow path.
// guacd writes element lengths without leading zeros (libguac formats them
// with %i), so this is the only encoding it can emit.
var clipboardOpcode = []byte("9.clipboard,")

// FilterToBrowser rewrites one complete frame (guacd → browser), dropping
// blocked clipboard and file streams. Fast path: when no stream is
// mid-drop and the frame opens no stream of a denied direction, the frame
// passes through untouched.
func (f *StreamFilter) FilterToBrowser(frame []byte) ([]byte, error) {
	f.mu.Lock()
	defer f.mu.Unlock()
	if len(f.blockedServer) == 0 && (!f.copyBlocked() || !bytes.Contains(frame, clipboardOpcode)) && !f.fileFrameToBrowser(frame) {
		return frame, nil
	}
	return f.rewrite(frame, "server")
}

// FilterToGuacd inspects one browser message (already known not to be
// tunnel-internal). It returns the bytes to forward to guacd (nil = drop)
// and an optional reply for the browser (the error ack of a refused
// clipboard or upload stream).
//
// The filter only holds if guacd reads the same instructions as it does,
// so a message guacd could read otherwise is an error, which closes the
// tunnel: one that is not whole instructions (guacd reads a byte stream,
// the rest could come in the next message; the portal's tunnel sends one
// instruction per message), a NUL (guacd compares opcodes and reads
// stream indices as C strings) and broken UTF-8 (guacd sizes a character
// by its first byte).
func (f *StreamFilter) FilterToGuacd(message []byte) (forward, reply []byte, err error) {
	if bytes.IndexByte(message, 0) >= 0 || !utf8.Valid(message) {
		return nil, nil, errors.New("browser message holds a NUL or invalid UTF-8")
	}
	if n, err := completePrefix(message); err != nil || n != len(message) {
		return nil, nil, fmt.Errorf("browser message is not whole instructions (%d of %d bytes): %v", n, len(message), err)
	}
	f.mu.Lock()
	defer f.mu.Unlock()
	if !f.pasteBlocked() && len(f.blockedClient) == 0 && !f.fileMessageToGuacd(message) {
		return message, nil, nil
	}
	kept, replies, err := f.rewriteWithReplies(message, "client")
	if err != nil {
		return nil, nil, err
	}
	return kept, replies, nil
}

// rewrite drops blocked-stream instructions from a frame (one direction).
func (f *StreamFilter) rewrite(frame []byte, side string) ([]byte, error) {
	kept, _, err := f.rewriteWithReplies(frame, side)
	return kept, err
}

// rewriteWithReplies walks the instructions of a complete frame, keeping
// or dropping them, and synthesizes error acks for refused client
// streams. Frames arrive pre-validated by the Framer, so a
// parse error here is a real protocol violation.
func (f *StreamFilter) rewriteWithReplies(frame []byte, side string) (kept []byte, replies []byte, err error) {
	blocked := f.blockedServer
	directionBlocked := f.copyBlocked()
	if side == "client" {
		blocked = f.blockedClient
		directionBlocked = f.pasteBlocked()
	}

	var out strings.Builder
	var reply strings.Builder
	r := bufio.NewReader(bytes.NewReader(frame))
	for {
		if _, peekErr := r.Peek(1); peekErr != nil {
			break // end of frame
		}
		inst, err := ReadInstruction(r)
		if err != nil {
			return nil, nil, err
		}
		stream := -1
		if at := streamArg(inst.Opcode); at >= 0 {
			if at >= len(inst.Args) {
				return nil, nil, fmt.Errorf("%s without a stream index", inst.Opcode)
			}
			if stream, err = streamIndex(inst.Args[at], side); err != nil {
				return nil, nil, err
			}
		}
		if f.dropFileInstruction(inst, stream, side, blocked, &out, &reply) {
			continue
		}
		switch inst.Opcode {
		case "clipboard":
			if directionBlocked {
				blocked[stream] = true
				// One increment per blocked STREAM (this instruction opens
				// it); the dropped blob/end continuations don't recount.
				direction := "copy"
				if side == "client" {
					direction = "paste"
				}
				metrics.ClipboardBlocked.WithLabelValues(direction).Inc()
				if side == "client" {
					// The writer aborts cleanly instead of waiting for an
					// ack that will never come.
					reply.WriteString(Instruction{Opcode: "ack",
						Args: []string{inst.Args[0], "clipboard disabled by policy", statusForbidden}}.Encode())
				}
				continue
			}
		case "blob":
			if blocked[stream] {
				continue
			}
		case "end":
			if blocked[stream] {
				delete(blocked, stream)
				continue
			}
			if side == "client" {
				delete(f.uploads, stream)
			}
		}
		// A stream accepted on an index whose last, dropped stream never
		// ended: the index is this stream's now.
		if inst.Opcode != "blob" && inst.Opcode != "end" {
			delete(blocked, stream)
		}
		out.WriteString(inst.Encode())
	}
	if reply.Len() == 0 {
		return []byte(out.String()), nil, nil
	}
	return []byte(out.String()), []byte(reply.String()), nil
}

// maxStreams is how many streams guacd allows one user
// (GUAC_USER_MAX_STREAMS): it refuses a browser's index past it.
const maxStreams = 64

// streamArg is the position of the stream index among the arguments of
// an instruction that opens or carries a stream, -1 for any other. An
// "ack" names a stream of the other side, which this side does not track.
func streamArg(opcode string) int {
	switch opcode {
	case "clipboard", "file", "pipe", "audio", "video", "img", "argv", "blob", "end":
		return 0
	case "put", "body":
		return 1
	}
	return -1
}

// streamIndex reads a stream index, only in the form guacd writes it:
// guacd reads one with atoi, which also takes " 3", "+3", "03" or "3x"
// for the stream this filter would know as another. A browser's is
// bounded as guacd bounds it, which also bounds the filter's tables.
func streamIndex(s, side string) (int, error) {
	n, err := strconv.Atoi(s)
	if err != nil || n < 0 || strconv.Itoa(n) != s || (side == "client" && n >= maxStreams) {
		return 0, fmt.Errorf("illegal stream index %q", s)
	}
	return n, nil
}

// ControlMessage is a WaaS tunnel-internal control sent by the frontend
// overlay (zero-length opcode, first arg "waas-clipboard").
const controlClipboard = "waas-clipboard"

// HandleControl processes a tunnel-internal message. It returns the reply
// to send back to the browser ("" = no reply, message unrecognized).
// Recognized controls:
//
//	0.,14.waas-clipboard,4.copy,1.<0|1>;   toggle remote→local
//	0.,14.waas-clipboard,5.paste,1.<0|1>;  toggle local→remote
//
// The reply mirrors the EFFECTIVE state (clamped to the policy grant), so
// the overlay always displays what is actually enforced.
func (f *StreamFilter) HandleControl(message []byte) []byte {
	inst, err := ReadInstruction(bufio.NewReader(bytes.NewReader(message)))
	if err != nil || inst.Opcode != "" || len(inst.Args) < 3 || inst.Args[0] != controlClipboard {
		return nil
	}
	enable := inst.Args[2] == "1"
	var effective bool
	switch inst.Args[1] {
	case "copy":
		effective = f.SetCopy(enable)
	case "paste":
		effective = f.SetPaste(enable)
	default:
		return nil
	}
	state := "0"
	if effective {
		state = "1"
	}
	return []byte(Instruction{Opcode: "", Args: []string{controlClipboard, inst.Args[1], state}}.Encode())
}
