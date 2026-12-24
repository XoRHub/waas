package service

import "testing"

func TestWaasCompatible(t *testing.T) {
	yes, no := true, false
	cases := []struct {
		name     string
		rng      string
		platform string
		want     *bool
	}{
		{">= holds on equality", ">=0.9.0", "0.9.0", &yes},
		{">= fails below", ">=0.9.0", "0.8.5", &no},
		{"> strict fails on equality", ">0.9.0", "0.9.0", &no},
		{"> holds above", ">0.9.0", "0.9.1", &yes},
		{"<= holds on equality", "<=1.0.0", "1.0.0", &yes},
		{"<= fails above", "<=1.0.0", "1.0.1", &no},
		{"< strict fails on equality", "<1.0.0", "1.0.0", &no},
		{"< holds below", "<1.0.0", "0.9.9", &yes},
		{"= holds", "=0.9.0", "0.9.0", &yes},
		{"= fails", "=0.9.0", "0.9.1", &no},
		{"bare version means =", "0.9.0", "0.9.0", &yes},
		{"bare version mismatch", "0.9.0", "0.10.0", &no},
		{"AND of two comparators, both hold", ">=0.8 <1.0", "0.9.3", &yes},
		{"AND of two comparators, upper fails", ">=0.8 <1.0", "1.0.0", &no},
		{"AND of two comparators, lower fails", ">=0.8 <1.0", "0.7.9", &no},
		{"v prefix in the range", ">=v0.9.0", "0.9.0", &yes},
		{"v prefix on the platform", ">=0.9.0", "v0.9.1", &yes},
		{"patch-less range, patch-less platform", ">=0.9", "0.9", &yes},
		{"patch-less range equals any zero patch", "=0.9", "0.9.0", &yes},
		{"patch-less bound against a patched platform", "<=0.9", "0.9.1", &no},
		{"numeric, not lexical, comparison", ">=0.9", "0.10.0", &yes},
		{"surrounding and repeated whitespace", "  >=0.8   <1.0 ", "0.9.0", &yes},
		{"platform pre-release suffix is ignored", ">=0.9.0", "0.9.0-rc1", &yes},
		{"empty range is unknown", "", "0.9.0", nil},
		{"blank range is unknown", "   ", "0.9.0", nil},
		{"empty platform is unknown", ">=0.9.0", "", nil},
		{"unparseable platform is unknown", ">=0.9.0", "dev", nil},
		{"garbage range is unknown", "whenever", "0.9.0", nil},
		{"one garbage comparator poisons the range", ">=0.8 nope", "0.9.0", nil},
		{"unknown operator is unknown", "~>0.9", "0.9.0", nil},
		{"major-only version is unknown", ">=1", "1.0.0", nil},
		{"detached operator is unknown", ">= 0.9", "0.9.0", nil},
		{"trailing garbage on a version is unknown", ">=0.9.0abc", "0.9.0", nil},
		{"four components is unknown", ">=0.9.0.1", "0.9.0", nil},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			got := waasCompatible(tc.rng, tc.platform)
			if (got == nil) != (tc.want == nil) || (got != nil && *got != *tc.want) {
				t.Fatalf("waasCompatible(%q, %q) = %s, want %s", tc.rng, tc.platform, fmtBool(got), fmtBool(tc.want))
			}
		})
	}
}

func fmtBool(b *bool) string {
	if b == nil {
		return "unknown"
	}
	if *b {
		return "true"
	}
	return "false"
}
