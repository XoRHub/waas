package service

import (
	"context"
	"strings"
	"testing"

	"github.com/xorhub/waas/api-server/internal/model"
)

func TestDisplayName(t *testing.T) {
	long := strings.Repeat("é", 100)
	family := "👨\u200d👩\u200d👧"
	for name, tc := range map[string]struct {
		in       string
		rejected bool
		cleaned  string // what both paths store when accepted
	}{
		"plain, trimmed":  {in: "  Jane Doe\n", cleaned: "Jane Doe"},
		"joiners":         {in: family + " می\u200cخواهم", cleaned: family + " می\u200cخواهم"},
		"100 runes":       {in: long, cleaned: long},
		"101 runes":       {in: long + "x", rejected: true, cleaned: long},
		"whitespace only": {in: " \t\u00a0 ", cleaned: ""},
		"nothing visible": {in: "\u200b\u200d\u3164", cleaned: ""},
		"newline":         {in: "Jane\nDoe", rejected: true, cleaned: "Jane Doe"},
		"line separator":  {in: "Jane\u2028Doe", rejected: true, cleaned: "Jane Doe"},
		"RTL override":    {in: "Jane\u202eeoD", rejected: true, cleaned: "JaneeoD"},
		"control only":    {in: "\x00\u200f", rejected: true, cleaned: ""},
	} {
		t.Run(name, func(t *testing.T) {
			got, err := validateDisplayName("displayName", tc.in)
			if (err != nil) != tc.rejected {
				t.Fatalf("validate: rejected=%v, got %v", tc.rejected, err)
			}
			if !tc.rejected && got != tc.cleaned {
				t.Fatalf("validate: want %q, got %q", tc.cleaned, got)
			}
			id := (&OIDCService{}).identityFromClaims("sub", map[string]any{"name": tc.in})
			if id.DisplayName != tc.cleaned {
				t.Fatalf("claim: want %q, got %q", tc.cleaned, id.DisplayName)
			}
		})
	}
}

// A name stored before the rules must not block a save that resends it.
func TestUpdateProfileKeepsUnchangedOldDisplayName(t *testing.T) {
	old := " old\nname "
	svc, users := newUserFixture(t, []model.User{{ID: "u-bob", Username: "bob", DisplayName: old}})
	ctx, actor := context.Background(), Actor{ID: "u-bob"}

	if _, err := svc.UpdateProfile(ctx, actor, UpdateProfileInput{DisplayName: &old, Email: strptr("bob@example.com")}); err != nil {
		t.Fatalf("unchanged name: %v", err)
	}
	if _, err := svc.UpdateProfile(ctx, actor, UpdateProfileInput{DisplayName: strptr("new\nname")}); err == nil {
		t.Fatal("a changed invalid name must be rejected")
	}
	stored, _ := users.FindByID(ctx, "u-bob")
	if stored.DisplayName != old || stored.Email != "bob@example.com" {
		t.Fatalf("unexpected stored user: %+v", stored)
	}
}
