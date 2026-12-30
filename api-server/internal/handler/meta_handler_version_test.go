package handler

import (
	"net/http/httptest"
	"strings"
	"testing"
)

// An unset WAAS_VERSION must still serialize the field, as "".
func TestMetaVersion(t *testing.T) {
	for _, v := range []string{"", "0.9.0"} {
		rec := httptest.NewRecorder()
		NewMetaHandler(v).Version(rec, httptest.NewRequest("GET", "/api/v1/meta/version", nil))
		if want := `{"data":{"version":"` + v + `"}}`; strings.TrimSpace(rec.Body.String()) != want {
			t.Fatalf("body = %s, want %s", rec.Body.String(), want)
		}
	}
}
