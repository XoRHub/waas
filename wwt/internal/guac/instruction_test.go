package guac

import (
	"bufio"
	"bytes"
	"fmt"
	"slices"
	"strings"
	"testing"
)

// TestReadInstructionRejectsIllegalLength verifies the length guard: an
// attacker-controlled element length must never panic make() (negative) or
// force a huge allocation (unbounded). ReadInstruction must return an error
// instead — the point of the test is the absence of a panic.
func TestReadInstructionRejectsIllegalLength(t *testing.T) {
	cases := []struct {
		name string
		wire string
	}{
		{"negative one", "-1.x,"},
		{"negative multi digit", "-5.abc;"},
		{"just above cap", fmt.Sprintf("%d.x,", MaxPendingBytes+1)},
		{"multi gigabyte", "2000000000.x,"},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			// A panic would abort this subtest, so reaching the assertion
			// at all already proves make() was never called with a bad cap.
			_, err := ReadInstruction(bufio.NewReader(strings.NewReader(tc.wire)))
			if err == nil {
				t.Fatalf("expected an error for %q, got nil", tc.wire)
			}
		})
	}
}

// TestReadInstructionAcceptsLegalLengths is the regression guard: every valid
// length (including a 0-length empty element and multi-byte runes) must still
// parse exactly as before the length guard was added.
func TestReadInstructionAcceptsLegalLengths(t *testing.T) {
	cases := []struct {
		name string
		inst Instruction
	}{
		{"empty element", Instruction{Opcode: "", Args: []string{"ping"}}},
		{"plain", Instruction{Opcode: "connect", Args: []string{"host", "5901"}}},
		{"multi byte runes", Instruction{Opcode: "name", Args: []string{"pöstgrés"}}},
		{"at cap boundary", Instruction{Opcode: "blob", Args: []string{"0", strings.Repeat("a", 8)}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			encoded := tc.inst.Encode()
			decoded, err := ReadInstruction(bufio.NewReader(strings.NewReader(encoded)))
			if err != nil {
				t.Fatalf("ReadInstruction(%q): %v", encoded, err)
			}
			if decoded.Encode() != encoded {
				t.Fatalf("round trip mismatch: got %q want %q", decoded.Encode(), encoded)
			}
		})
	}
}

func TestReadInstructionRejectsBrokenInput(t *testing.T) {
	for name, wire := range map[string]string{
		"empty stream":          "",
		"no dot":                "4",
		"empty length":          ".sync;",
		"non numeric length":    "x.sync;",
		"length overflow":       "99999999999999999999.x;",
		"truncated value":       "4.sy",
		"length past the value": "9.sync;",
		"missing separator":     "4.sync",
		"wrong separator":       "4.sync!",
		"length short of value": "3.sync;",
		"truncated second arg":  "4.sync,1.",
		"trailing comma":        "4.sync,",
	} {
		t.Run(name, func(t *testing.T) {
			if inst, err := ReadInstruction(bufio.NewReader(strings.NewReader(wire))); err == nil {
				t.Fatalf("%q: want an error, got %+v", wire, inst)
			}
		})
	}
}

// Whatever the bytes, the parser never panics, and what it accepts survives
// a re-encode unchanged.
func FuzzReadInstruction(f *testing.F) {
	for _, seed := range []string{
		"4.sync,8.12345678;", "0.,4.ping,1.1;", "4.name,8.pöstgrés;", "1.\xff;",
		"-1.x,", "+4.sync;", "2000000000.x,", "4.sync,", "3.sync;",
	} {
		f.Add([]byte(seed))
	}
	f.Fuzz(func(t *testing.T, wire []byte) {
		inst, err := ReadInstruction(bufio.NewReader(bytes.NewReader(wire)))
		if err != nil {
			return
		}
		again, err := ReadInstruction(bufio.NewReader(strings.NewReader(inst.Encode())))
		if err != nil {
			t.Fatalf("re-parsing %q: %v", inst.Encode(), err)
		}
		if again.Opcode != inst.Opcode || !slices.Equal(again.Args, inst.Args) {
			t.Fatalf("round trip of %q: got %+v, want %+v", wire, again, inst)
		}
	})
}
