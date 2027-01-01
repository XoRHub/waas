package model

import (
	"encoding/json"
	"testing"
)

// An empty allow-list closes every override: dropped from the JSON, it
// would read as no restriction at all.
func TestQuotaStatusKeepsAnEmptyOverrideAllowList(t *testing.T) {
	for name, tc := range map[string]struct {
		allowed []string
		want    string
	}{
		"no restriction": {nil, ""},
		"all closed":     {[]string{}, "[]"},
		"some open":      {[]string{"env"}, `["env"]`},
	} {
		t.Run(name, func(t *testing.T) {
			raw, err := json.Marshal(QuotaStatus{AllowedOverrides: tc.allowed})
			if err != nil {
				t.Fatalf("marshal: %v", err)
			}
			var fields map[string]json.RawMessage
			if err := json.Unmarshal(raw, &fields); err != nil {
				t.Fatalf("unmarshal: %v", err)
			}
			if got := string(fields["allowedOverrides"]); got != tc.want {
				t.Fatalf("allowedOverrides = %q, want %q in %s", got, tc.want, raw)
			}
		})
	}
}
