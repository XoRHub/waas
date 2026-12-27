package guac

import (
	"strconv"
	"strings"
	"testing"

	"github.com/xorhub/waas/shared/auth"
)

var allClipboard = auth.ClipboardGrant{Copy: true, Paste: true}

// toGuacd runs one browser message through the filter.
func toGuacd(t *testing.T, f *StreamFilter, instructions ...Instruction) (forward, reply string) {
	t.Helper()
	fwd, rep, err := f.FilterToGuacd(wire(instructions...))
	if err != nil {
		t.Fatal(err)
	}
	return string(fwd), string(rep)
}

func toBrowser(t *testing.T, f *StreamFilter, instructions ...Instruction) string {
	t.Helper()
	out, err := f.FilterToBrowser(wire(instructions...))
	if err != nil {
		t.Fatal(err)
	}
	return string(out)
}

// A session without the SFTP grant (every in-cluster one) carries no file
// instruction in either direction, whatever guacd or the browser sends.
func TestFilesDeniedDropsEveryFileInstruction(t *testing.T) {
	f := NewStreamFilter(allClipboard, auth.FileTransferGrant{})

	got := toBrowser(t, f,
		Instruction{Opcode: "filesystem", Args: []string{"0", "/"}},
		Instruction{Opcode: "file", Args: []string{"2", "application/octet-stream", "secret"}},
		Instruction{Opcode: "blob", Args: []string{"2", "c2VjcmV0"}},
		Instruction{Opcode: "end", Args: []string{"2"}},
		Instruction{Opcode: "body", Args: []string{"0", "3", streamIndexType, "/"}},
		Instruction{Opcode: "sync", Args: []string{"1"}},
	)
	if got != string(wire(Instruction{Opcode: "sync", Args: []string{"1"}})) {
		t.Fatalf("only the sync may reach the browser, got %q", got)
	}

	fwd, reply := toGuacd(t, f,
		Instruction{Opcode: "get", Args: []string{"0", "/etc/passwd"}},
		Instruction{Opcode: "key", Args: []string{"65", "1"}},
	)
	if strings.Contains(fwd, "get") || !strings.Contains(fwd, "key") || reply != "" {
		t.Fatalf("get must be dropped alone: forward %q, reply %q", fwd, reply)
	}
	// A length with leading zeros must not slip past the fast path.
	raw, _, err := f.FilterToGuacd([]byte("03.put,1.0,1.5,4.text,2./x;4.blob,1.5,4.QUJD;3.end,1.5;"))
	if err != nil || len(raw) != 0 {
		t.Fatalf("a put with a padded length must be dropped, got %q (%v)", raw, err)
	}
	for _, open := range []Instruction{
		{Opcode: "put", Args: []string{"0", "7", "text/plain", "/tmp/x"}},
		{Opcode: "file", Args: []string{"7", "text/plain", "x"}},
	} {
		fwd, reply = toGuacd(t, f, open,
			Instruction{Opcode: "blob", Args: []string{"7", "QUJD"}},
			Instruction{Opcode: "end", Args: []string{"7"}},
		)
		want := Instruction{Opcode: "ack", Args: []string{"7", "upload disabled by policy", statusForbidden}}.Encode()
		if fwd != "" || reply != want {
			t.Fatalf("%s: forward %q, reply %q", open.Opcode, fwd, reply)
		}
	}
}

// Each direction is filtered on its own; a directory listing passes with
// either one.
func TestFilesDirections(t *testing.T) {
	listing := Instruction{Opcode: "body", Args: []string{"0", "3", streamIndexType, "/"}}
	content := Instruction{Opcode: "body", Args: []string{"0", "4", "application/octet-stream", "/f"}}
	put := Instruction{Opcode: "put", Args: []string{"0", "1", "text/plain", "/f"}}

	up := NewStreamFilter(allClipboard, auth.FileTransferGrant{Upload: true})
	got := toBrowser(t, up, Instruction{Opcode: "filesystem", Args: []string{"0", "/"}}, listing, content,
		Instruction{Opcode: "blob", Args: []string{"4", "c2VjcmV0"}}, Instruction{Opcode: "blob", Args: []string{"3", "e30="}})
	if !strings.Contains(got, "filesystem") || !strings.Contains(got, streamIndexType) || !strings.Contains(got, "e30=") ||
		strings.Contains(got, "octet-stream") || strings.Contains(got, "c2VjcmV0") {
		t.Fatalf("upload-only: the listing passes, the file content does not, got %q", got)
	}
	if fwd, reply := toGuacd(t, up, put); fwd != put.Encode() || reply != "" {
		t.Fatalf("upload-only: put must pass, forward %q, reply %q", fwd, reply)
	}

	down := NewStreamFilter(allClipboard, auth.FileTransferGrant{Download: true})
	if got := toBrowser(t, down, listing, content); got != listing.Encode()+content.Encode() {
		t.Fatalf("download-only: bodies must pass, got %q", got)
	}
	if fwd, reply := toGuacd(t, down, put); fwd != "" || !strings.Contains(reply, statusForbidden) {
		t.Fatalf("download-only: put must be refused, forward %q, reply %q", fwd, reply)
	}
}

// The cap counts each upload stream's decoded bytes: the blob that passes
// it is dropped, guacd is told the stream ended, the browser gets an error
// ack and the rest of the stream goes nowhere. A new stream starts at 0.
func TestFilesUploadCap(t *testing.T) {
	f := NewStreamFilter(allClipboard, auth.FileTransferGrant{Upload: true, Download: true, MaxUploadBytes: 5})
	blob := func(data string) Instruction { return Instruction{Opcode: "blob", Args: []string{"1", data}} }
	end := Instruction{Opcode: "end", Args: []string{"1"}}.Encode()

	put := Instruction{Opcode: "put", Args: []string{"0", "1", "text/plain", "/f"}}
	if fwd, reply := toGuacd(t, f, put, blob("QUJD"), blob("QUI=")); fwd != put.Encode()+blob("QUJD").Encode()+blob("QUI=").Encode() || reply != "" {
		t.Fatalf("5 bytes fit a 5-byte cap: forward %q, reply %q", fwd, reply)
	}
	fwd, reply := toGuacd(t, f, blob("QQ=="), blob("QUJD"))
	wantAck := Instruction{Opcode: "ack", Args: []string{"1", "upload exceeds the policy's size limit", statusOverrun}}.Encode()
	if fwd != end || reply != wantAck {
		t.Fatalf("the 6th byte must end the stream: forward %q, reply %q", fwd, reply)
	}
	if fwd, reply := toGuacd(t, f, blob("QUJD"), Instruction{Opcode: "end", Args: []string{"1"}}); fwd != "" || reply != "" {
		t.Fatalf("the rest of a cut stream must be dropped: forward %q, reply %q", fwd, reply)
	}
	// The index is free again after the browser's end.
	if fwd, _ := toGuacd(t, f, put, blob("QUJD"), Instruction{Opcode: "end", Args: []string{"1"}}); fwd != put.Encode()+blob("QUJD").Encode()+end {
		t.Fatalf("a new upload on the same index must pass, got %q", fwd)
	}
	if len(f.uploads) != 0 {
		t.Fatalf("ended uploads must not stay counted: %v", f.uploads)
	}
}

// What guacd reads otherwise than the filter would is refused whole, which
// closes the tunnel: nothing of it may reach guacd.
func TestFilterToGuacdRefusesWhatGuacdReadsOtherwise(t *testing.T) {
	none := auth.FileTransferGrant{}
	capped := auth.FileTransferGrant{Upload: true, Download: true, MaxUploadBytes: 5}
	noPaste := auth.ClipboardGrant{Copy: true}
	put := "3.put,1.0,1.1,4.text,2./x;"
	for name, tc := range map[string]struct {
		clipboard auth.ClipboardGrant
		files     auth.FileTransferGrant
		messages  []string
	}{
		// guacd reads a byte stream: the two halves are one put to it.
		"instruction split across messages": {allClipboard, none, []string{"3.pu", "t,1.0,1.5,4.text,2./x;"}},
		"message ending mid-instruction":    {allClipboard, none, []string{"3.key,2.65,1.1;3.pu"}},
		// guacd compares an opcode as a C string: a put and a clipboard.
		"NUL in a file opcode":      {allClipboard, none, []string{"5.put\x00x,1.0,1.5,4.text,2./x;"}},
		"NUL in a clipboard opcode": {noPaste, none, []string{"11.clipboard\x00x,1.0,10.text/plain;"}},
		// guacd sizes 0xE0 as three bytes and would swallow the separator.
		"invalid UTF-8": {allClipboard, none, []string{"1.\xe0,1.a;"}},
		// guacd's atoi reads each of these as stream 1, the one counted.
		"padded stream index":   {allClipboard, capped, []string{put, "4.blob,2.01,8.QUJDREVG;"}},
		"spaced stream index":   {allClipboard, capped, []string{put, "4.blob,2. 1,8.QUJDREVG;"}},
		"trailing stream index": {allClipboard, capped, []string{put, "4.blob,2.1x,8.QUJDREVG;"}},
		"padded opening index":  {allClipboard, capped, []string{"3.put,1.0,2.01,4.text,2./x;"}},
		"index past guacd's":    {allClipboard, capped, []string{"3.put,1.0,2.64,4.text,2./x;"}},
		"missing stream index":  {noPaste, none, []string{"9.clipboard;"}},
	} {
		f := NewStreamFilter(tc.clipboard, tc.files)
		var err error
		var last []byte
		for _, m := range tc.messages {
			if last, _, err = f.FilterToGuacd([]byte(m)); err != nil {
				break
			}
		}
		if err == nil {
			t.Errorf("%s: must be an error, forwarded %q", name, last)
		}
	}
}

// The tables are keyed on guacd's 64 stream indices: a browser cannot
// grow them, and an index is usable again once a stream is accepted on it.
func TestFilterTablesAreBounded(t *testing.T) {
	f := NewStreamFilter(allClipboard, auth.FileTransferGrant{})
	f.SetPaste(false)
	for i := 0; i < 200; i++ {
		// Never ended: each stays blocked.
		_, _, err := f.FilterToGuacd(wire(Instruction{Opcode: "clipboard", Args: []string{strconv.Itoa(i), "text/plain"}}))
		if (err != nil) != (i >= maxStreams) {
			t.Fatalf("stream %d: err = %v", i, err)
		}
	}
	if len(f.blockedClient) != maxStreams {
		t.Fatalf("blocked streams = %d, want %d", len(f.blockedClient), maxStreams)
	}

	// Paste back on: a stream opened on a still-blocked index passes whole.
	f.SetPaste(true)
	paste := wire(
		Instruction{Opcode: "clipboard", Args: []string{"3", "text/plain"}},
		Instruction{Opcode: "blob", Args: []string{"3", "QUJD"}},
		Instruction{Opcode: "end", Args: []string{"3"}},
	)
	if fwd, _, err := f.FilterToGuacd(paste); err != nil || string(fwd) != string(paste) {
		t.Fatalf("a stream accepted on a blocked index must pass, got %q (%v)", fwd, err)
	}
}

func TestBlobSize(t *testing.T) {
	// Padding ends the blob for guacd wherever it stands.
	for b64, want := range map[string]int64{"": 0, "QQ==": 1, "QUI=": 2, "QUJD": 3, "QUJDRA==": 4, "QUI": 2, "QQ": 1,
		"=QUJDREVG": 0, "QUJD=QUJDREVG": 3, "QQ=QUJD": 1} {
		if got := blobSize(b64); got != want {
			t.Errorf("blobSize(%q) = %d, want %d", b64, got, want)
		}
	}
}
