package selkies

import "testing"

func TestViewerOriginsRequireCanonicalSeparateSchemefulSite(t *testing.T) {
	for _, tc := range []struct {
		zone, portal string
		allowed      bool
	}{
		{"https://stream.example.com", "https://portal.example.com", true},
		{"https://stream.example.co.uk", "https://portal.example.co.uk", true},
		{"https://example.com", "https://portal.example.com", false},
		{"https://stream.example.com", "https://portal.other.com", false},
		{"https://stream.example.com", "https://stream.example.com", false},
		{"https://stream.example.com", "https://portal.stream.example.com", false},
		{"https://stream.example.com", "http://portal.example.com", false},
		{"https://*.stream.example.com", "https://portal.example.com", false},
		{"https://stream.example.com:8443", "https://portal.example.com", false},
		{"https://stream.example.com/anything", "https://portal.example.com", false},
		{"https://a.github.io", "https://b.github.io", false},
	} {
		if _, err := ViewerOrigins(tc.zone, tc.portal); (err == nil) != tc.allowed {
			t.Errorf("%s / %s: %v", tc.zone, tc.portal, err)
		}
	}
}
