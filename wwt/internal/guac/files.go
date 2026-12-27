package guac

import (
	"bytes"
	"strconv"
	"strings"
)

// The file-transfer half of the StreamFilter: guacd's own transfer (SFTP,
// exposed to the browser as a "filesystem" object), which only a remote
// endpoint that opted in gets. guacd already holds the grant as its
// sftp-disable-* parameters (handshake.go); the filter applies it again
// on the wire, and alone applies the upload size cap, which guacd lacks:
//
//	upload   = browser → guacd "put" (into the filesystem object) and
//	           "file" streams, with their "blob"/"end"
//	download = guacd → browser "body" (the answer to a "get") and "file"
//	           streams
//
// A directory listing is a "body" too, of the stream-index type: it passes
// with either direction granted, a browser needs it to pick where a file
// goes. With no direction granted the "filesystem" object itself and every
// "get" are dropped.

// Guacamole status codes carried by an error "ack".
const (
	statusForbidden = "771" // 0x0303 CLIENT_FORBIDDEN
	statusOverrun   = "781" // 0x030D CLIENT_OVERRUN
)

// streamIndexType is the mimetype of a directory listing.
const streamIndexType = "application/vnd.glyptodon.guacamole.stream-index+json"

// guacd writes element lengths without leading zeros (see
// clipboardOpcode), a browser may not: its opcodes are matched without
// their length.
var (
	serverFileOpcodes = [][]byte{[]byte("4.file,"), []byte("4.body,")}
	serverFilesystem  = []byte("10.filesystem,")
	clientFileOpcodes = [][]byte{[]byte(".put,"), []byte(".get,"), []byte(".file,")}
)

func containsAny(data []byte, patterns [][]byte) bool {
	for _, p := range patterns {
		if bytes.Contains(data, p) {
			return true
		}
	}
	return false
}

// fileFrameToBrowser reports whether a guacd frame may open a file stream
// the grant denies, and so must be walked.
func (f *StreamFilter) fileFrameToBrowser(frame []byte) bool {
	if f.files.Download {
		return false
	}
	return containsAny(frame, serverFileOpcodes) || (!f.files.Upload && bytes.Contains(frame, serverFilesystem))
}

// fileMessageToGuacd reports whether a browser message must be walked for
// the file rules: an upload is being counted, or it may carry a file
// instruction the grant denies or caps.
func (f *StreamFilter) fileMessageToGuacd(message []byte) bool {
	if len(f.uploads) > 0 {
		return true
	}
	if f.files.Upload && f.files.Download && f.files.MaxUploadBytes == 0 {
		return false
	}
	return containsAny(message, clientFileOpcodes)
}

// dropFileInstruction applies the file rules to one instruction and
// reports whether it is dropped. stream is its stream index (-1 where it
// has none), blocked the side's set of streams being dropped, whose
// "blob"/"end" the caller already handles; out and reply are the caller's
// forwarded bytes and its reply to the browser.
func (f *StreamFilter) dropFileInstruction(inst *Instruction, stream int, side string, blocked map[int]bool, out, reply *strings.Builder) bool {
	arg := func(i int) string {
		if i < len(inst.Args) {
			return inst.Args[i]
		}
		return ""
	}
	if side == "server" {
		switch inst.Opcode {
		case "filesystem":
			return !f.files.Upload && !f.files.Download
		case "file":
			if !f.files.Download {
				blocked[stream] = true
				return true
			}
		case "body":
			if !f.files.Download && (!f.files.Upload || arg(2) != streamIndexType) {
				blocked[stream] = true
				return true
			}
		}
		return false
	}

	refuse := func(why, status string) bool {
		blocked[stream] = true
		reply.WriteString(Instruction{Opcode: "ack", Args: []string{strconv.Itoa(stream), why, status}}.Encode())
		return true
	}
	switch inst.Opcode {
	case "get":
		return !f.files.Upload && !f.files.Download
	case "put", "file":
		if !f.files.Upload {
			return refuse("upload disabled by policy", statusForbidden)
		}
		if f.files.MaxUploadBytes > 0 {
			f.uploads[stream] = 0
		}
	case "blob":
		sent, counted := f.uploads[stream]
		if !counted {
			return false
		}
		if sent += blobSize(arg(1)); sent <= f.files.MaxUploadBytes {
			f.uploads[stream] = sent
			return false
		}
		// Past the cap: guacd is told the stream ended, so it closes the
		// (truncated) file, and the rest of the stream is dropped.
		delete(f.uploads, stream)
		out.WriteString(Instruction{Opcode: "end", Args: []string{strconv.Itoa(stream)}}.Encode())
		return refuse("upload exceeds the policy's size limit", statusOverrun)
	}
	return false
}

// blobSize is how many bytes guacd decodes from a base64 blob: 6 bits a
// character, whatever it is, up to the first padding, where its decoder
// stops.
func blobSize(b64 string) int64 {
	n := strings.IndexByte(b64, '=')
	if n < 0 {
		n = len(b64)
	}
	return int64(n) * 6 / 8
}
