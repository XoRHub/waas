package metakeys

import (
	"slices"
	"testing"
)

func TestCheckKey(t *testing.T) {
	denied := []string{
		"waas.xorhub.io/workspace",           // operator selector
		"waas.xorhub.io/owner",               // ownership
		"app.kubernetes.io/managed-by",       // *.kubernetes.io
		"pod-security.kubernetes.io/enforce", // PSA escalation
		"kubectl.kubernetes.io/default-container",
		"kubernetes.io/arch",
		"argocd.argoproj.io/sync-options", // GitOps ownership
		"sidecar.istio.io/inject",         // injector
		"linkerd.io/inject",
		"vault.hashicorp.com/agent-inject",
		"node.k8s.io/foo",
		"istio-injection",
		"admission.gatekeeper.sh/ignore",
		"",
	}
	for _, key := range denied {
		if err := CheckKey(key); err == nil {
			t.Errorf("CheckKey(%q) must be denied", key)
		}
	}
	allowed := []string{
		"team",
		"cost-center",
		"example.com/team",
		"monitoring.grafana.com/scrape",
		"notkubernetes.io-lookalike", // no "/" → plain name, allowed
	}
	for _, key := range allowed {
		if err := CheckKey(key); err != nil {
			t.Errorf("CheckKey(%q): %v", key, err)
		}
	}
}

func TestConfiguredDenylist(t *testing.T) {
	saved := denied
	t.Cleanup(func() { denied = saved })

	if got := load("", false); !slices.Equal(got, slices.Concat(floor, defaultDenylist)) {
		t.Fatalf("unset must give the defaults: %v", got)
	}
	if got := load("", true); !slices.Equal(got, floor) {
		t.Fatalf("set but empty must leave the floor only: %v", got)
	}

	denied = load(" example.com , ,team", true)
	for _, key := range []string{"example.com/a", "sub.example.com/a", "example.com", "team", "kubernetes.io/arch", "waas.xorhub.io/owner"} {
		if CheckKey(key) == nil {
			t.Errorf("CheckKey(%q) must be denied", key)
		}
	}
	// Default entries are removable; a bare entry is an exact match only.
	for _, key := range []string{"istio-injection", "sidecar.istio.io/inject", "my.team", "team.io/a", "notexample.com/a"} {
		if err := CheckKey(key); err != nil {
			t.Errorf("CheckKey(%q): %v", key, err)
		}
	}
}

func TestDenylistEntryForms(t *testing.T) {
	saved := denied
	t.Cleanup(func() { denied = saved })

	denied = load("*.Istio.IO,.linkerd.io,cilium.io/,sidecar.example.com/Inject,Team", true)
	for _, key := range []string{"istio.io/a", "sidecar.istio.io/inject", "linkerd.io/inject", "cilium.io/a", "sidecar.example.com/Inject", "Team"} {
		if CheckKey(key) == nil {
			t.Errorf("CheckKey(%q) must be denied", key)
		}
	}
	// A full key denies that key only; bare names stay case-sensitive.
	for _, key := range []string{"sidecar.example.com/other", "team"} {
		if err := CheckKey(key); err != nil {
			t.Errorf("CheckKey(%q): %v", key, err)
		}
	}
}

// TestLonghornDomainStaysAllowed freezes the decision that longhorn.io
// is NOT in the default denylist: templates enroll home volumes into Longhorn
// recurring backup jobs through these exact PVC labels
// (spec.homeVolume.volumeClaimTemplate.metadata.labels). Widening the denylist to longhorn.io would
// silently break every existing backup template.
func TestLonghornDomainStaysAllowed(t *testing.T) {
	for _, key := range []string{
		"recurring-job.longhorn.io/source",
		"recurring-job-group.longhorn.io/backup-daily",
	} {
		if err := CheckKey(key); err != nil {
			t.Errorf("CheckKey(%q): %v — the Longhorn domain must stay user-writable", key, err)
		}
	}
}

func TestCheckMapReportsFirstReservedKey(t *testing.T) {
	if err := Check(map[string]string{"team": "red", "cost-center": "42"}); err != nil {
		t.Fatalf("clean map rejected: %v", err)
	}
	if err := Check(map[string]string{"team": "red", "kubernetes.io/arch": "amd64"}); err == nil {
		t.Fatal("reserved key must fail the whole map")
	}
	if err := Check(nil); err != nil {
		t.Fatalf("empty map rejected: %v", err)
	}
}

func TestMergeAllowedEmptyStaysNil(t *testing.T) {
	// nil in, nil out — callers stamp the result straight into
	// ObjectMeta, where nil and {} serialize differently.
	if out := MergeAllowed(nil, nil); out != nil {
		t.Fatalf("MergeAllowed(nil, nil) = %v, want nil", out)
	}
	if out := MergeAllowed(map[string]string{}, nil); out != nil {
		t.Fatalf("MergeAllowed({}, nil) = %v, want nil", out)
	}
}

func TestMergeAllowedPlatformWins(t *testing.T) {
	out := MergeAllowed(
		map[string]string{
			"team":                     "red",
			"waas.xorhub.io/workspace": "spoofed", // silently dropped
		},
		map[string]string{"waas.xorhub.io/workspace": "real"},
	)
	if out["team"] != "red" {
		t.Fatalf("user key lost: %v", out)
	}
	if out["waas.xorhub.io/workspace"] != "real" {
		t.Fatalf("platform key must win: %v", out)
	}
}
