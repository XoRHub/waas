package handler

import (
	"encoding/json"
	"fmt"
	"net/http"
	"net/http/httptest"
	"testing"

	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	"k8s.io/apimachinery/pkg/util/validation/field"

	"github.com/xorhub/waas/api-server/internal/apierror"
)

// A cluster refusal of the written object is the caller's 400, worded from
// its causes only: no object name, kind or wrapping chain.
func TestFailClusterInvalid(t *testing.T) {
	invalid := func(errs ...*field.Error) error {
		return fmt.Errorf("creating template secret-name: %w", apierrors.NewInvalid(
			schema.GroupKind{Group: "waas.xorhub.io", Kind: "WorkspaceTemplate"}, "secret-name", errs))
	}
	port := field.Invalid(field.NewPath("spec", "protocols").Index(0).Child("port"), 70000, "too big")
	image := field.Required(field.NewPath("spec", "image"), "")
	for _, tc := range []struct {
		name   string
		err    error
		status int
		detail string
	}{
		{"causes", invalid(port, image), http.StatusBadRequest,
			"spec.protocols[0].port: Invalid value: 70000: too big; spec.image: Required value"},
		{"root cause", invalid(field.Invalid(nil, "x", "rule failed")), http.StatusBadRequest,
			`Invalid value: "x": rule failed`},
		{"no causes", invalid(), http.StatusBadRequest, "the cluster refused the object as invalid"},
		{"problem wins", apierror.Conflict("busy"), http.StatusConflict, "busy"},
		{"other cluster error", apierrors.NewForbidden(schema.GroupResource{}, "x", fmt.Errorf("rbac")),
			http.StatusInternalServerError, "an unexpected error occurred"},
	} {
		t.Run(tc.name, func(t *testing.T) {
			w := httptest.NewRecorder()
			fail(w, httptest.NewRequest(http.MethodPost, "/", nil), tc.err)
			var got apierror.Problem
			if err := json.Unmarshal(w.Body.Bytes(), &got); err != nil {
				t.Fatal(err)
			}
			if w.Code != tc.status || got.Detail != tc.detail {
				t.Fatalf("got %d %q, want %d %q", w.Code, got.Detail, tc.status, tc.detail)
			}
		})
	}
}
