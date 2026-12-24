package policy

import (
	"errors"
	"maps"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func TestEffectivePodSecurity(t *testing.T) {
	const (
		priv = waasv1alpha2.PodSecurityPrivileged
		base = waasv1alpha2.PodSecurityBaseline
		rest = waasv1alpha2.PodSecurityRestricted
	)
	type spec = waasv1alpha2.PodSecuritySpec
	cases := []struct {
		name     string
		template *spec
		platform spec
		want     spec
		labels   map[string]string
	}{
		{
			name: "nothing set falls back to the built-in, no audit label",
			want: spec{Enforce: base, Warn: rest},
			labels: map[string]string{
				"pod-security.kubernetes.io/enforce": "baseline",
				"pod-security.kubernetes.io/warn":    "restricted",
			},
		},
		{
			name:     "platform default only",
			platform: spec{Enforce: rest, Warn: rest, Audit: rest},
			want:     spec{Enforce: rest, Warn: rest, Audit: rest},
			labels: map[string]string{
				"pod-security.kubernetes.io/enforce": "restricted",
				"pod-security.kubernetes.io/warn":    "restricted",
				"pod-security.kubernetes.io/audit":   "restricted",
			},
		},
		{
			name:     "template wins over the platform default",
			template: &spec{Enforce: priv, Warn: priv, Audit: base},
			platform: spec{Enforce: rest, Warn: rest, Audit: rest},
			want:     spec{Enforce: priv, Warn: priv, Audit: base},
			labels: map[string]string{
				"pod-security.kubernetes.io/enforce": "privileged",
				"pod-security.kubernetes.io/warn":    "privileged",
				"pod-security.kubernetes.io/audit":   "baseline",
			},
		},
		{
			name:     "partial override: only warn",
			template: &spec{Warn: base},
			platform: spec{Enforce: rest},
			want:     spec{Enforce: rest, Warn: base},
			labels: map[string]string{
				"pod-security.kubernetes.io/enforce": "restricted",
				"pod-security.kubernetes.io/warn":    "baseline",
			},
		},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			tpl := &waasv1alpha2.WorkspaceTemplate{ObjectMeta: metav1.ObjectMeta{Name: "t"}}
			if tc.template != nil {
				tpl.Spec.Placement = &waasv1alpha2.WorkspacePlacement{PodSecurity: tc.template}
			}
			got := EffectivePodSecurity(tpl, tc.platform)
			if got != tc.want {
				t.Fatalf("effective = %+v, want %+v", got, tc.want)
			}
			if labels := PodSecurityLabels(got); !maps.Equal(labels, tc.labels) {
				t.Fatalf("labels = %v, want %v", labels, tc.labels)
			}
		})
	}
}

func TestPodSecurityFromEnv(t *testing.T) {
	for _, key := range []string{"WAAS_POD_SECURITY_ENFORCE", "WAAS_POD_SECURITY_WARN", "WAAS_POD_SECURITY_AUDIT"} {
		t.Setenv(key, "")
	}
	if got, err := PodSecurityFromEnv(); err != nil || got != (waasv1alpha2.PodSecuritySpec{}) {
		t.Fatalf("unset env: got %+v, %v", got, err)
	}
	t.Setenv("WAAS_POD_SECURITY_ENFORCE", "restricted")
	t.Setenv("WAAS_POD_SECURITY_AUDIT", "baseline")
	got, err := PodSecurityFromEnv()
	if err != nil || got != (waasv1alpha2.PodSecuritySpec{Enforce: "restricted", Audit: "baseline"}) {
		t.Fatalf("got %+v, %v", got, err)
	}
	t.Setenv("WAAS_POD_SECURITY_WARN", "Restricted")
	if _, err := PodSecurityFromEnv(); err == nil {
		t.Fatal("an unknown level must be refused, not silently dropped")
	}
}

// The comparison itself is covered through the template webhook; here:
// no listing without an explicit enforce, and a listing error is silence.
func TestPodSecurityConflictWarningListsOnlyWhenNeeded(t *testing.T) {
	called := false
	spy := func() ([]waasv1alpha2.WorkspaceTemplate, error) { called = true; return nil, nil }
	for _, placement := range []*waasv1alpha2.WorkspacePlacement{
		nil, {}, {PodSecurity: &waasv1alpha2.PodSecuritySpec{Warn: "restricted"}},
	} {
		if w := PodSecurityConflictWarning("t", placement, spy); w != "" || called {
			t.Fatalf("no explicit enforce: no listing, no warning (got %q, listed %v)", w, called)
		}
	}
	failing := func() ([]waasv1alpha2.WorkspaceTemplate, error) { return nil, errors.New("boom") }
	enforced := &waasv1alpha2.WorkspacePlacement{PodSecurity: &waasv1alpha2.PodSecuritySpec{Enforce: "restricted"}}
	if w := PodSecurityConflictWarning("t", enforced, failing); w != "" {
		t.Fatalf("a listing error is best-effort silence, got %q", w)
	}
}
