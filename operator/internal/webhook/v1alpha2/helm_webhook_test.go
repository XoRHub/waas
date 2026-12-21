package v1alpha2

// The chart's ValidatingWebhookConfiguration is hand-written: nothing else
// catches it pointing at paths or an API version the operator no longer
// serves, which silently disables admission (or fails every write).

import (
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	admissionv1 "k8s.io/api/admissionregistration/v1"
	"sigs.k8s.io/yaml"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

func loadWebhooks(t *testing.T, path string) map[string]admissionv1.ValidatingWebhook {
	t.Helper()
	raw, err := os.ReadFile(path)
	if err != nil {
		t.Fatal(err)
	}
	for _, doc := range strings.Split(string(raw), "\n---") {
		if !strings.Contains(doc, "kind: ValidatingWebhookConfiguration\n") {
			continue
		}
		// Template directives only carry names, namespaces and labels: dropping them leaves parseable YAML.
		var kept []string
		for _, line := range strings.Split(doc, "\n") {
			if !strings.Contains(line, "{{") {
				kept = append(kept, line)
			}
		}
		cfg := &admissionv1.ValidatingWebhookConfiguration{}
		if err := yaml.Unmarshal([]byte(strings.Join(kept, "\n")), cfg); err != nil {
			t.Fatalf("parsing %s: %v", path, err)
		}
		hooks := map[string]admissionv1.ValidatingWebhook{}
		for _, h := range cfg.Webhooks {
			hooks[h.Name] = h
		}
		return hooks
	}
	t.Fatalf("no ValidatingWebhookConfiguration in %s", path)
	return nil
}

func TestHelmWebhooksMatchGeneratedManifest(t *testing.T) {
	generated := loadWebhooks(t, filepath.Join("..", "..", "..", "config", "webhook", "manifests.yaml"))
	chart := loadWebhooks(t, filepath.Join("..", "..", "..", "..", "helm", "waas", "templates", "operator", "webhook.yaml"))

	if len(generated) != len(chart) {
		t.Errorf("chart declares %d webhooks, the markers generate %d", len(chart), len(generated))
	}
	// controller-runtime serves /validate-<group with dashes>-<version>-<kind>.
	servedPrefix := "/validate-" + strings.ReplaceAll(waasv1alpha2.GroupVersion.Group, ".", "-") + "-" + waasv1alpha2.GroupVersion.Version + "-"
	for name, gen := range generated {
		if !strings.HasPrefix(*gen.ClientConfig.Service.Path, servedPrefix) {
			t.Errorf("%s: marker path %s is not served under %s", name, *gen.ClientConfig.Service.Path, servedPrefix)
		}
		for _, r := range gen.Rules {
			if !slices.Equal(r.APIVersions, []string{waasv1alpha2.GroupVersion.Version}) {
				t.Errorf("%s: marker versions %v != GroupVersion %s", name, r.APIVersions, waasv1alpha2.GroupVersion.Version)
			}
		}
		got, ok := chart[name]
		if !ok {
			t.Errorf("chart is missing webhook %s", name)
			continue
		}
		if *got.ClientConfig.Service.Path != *gen.ClientConfig.Service.Path {
			t.Errorf("%s: chart path %s != generated %s", name, *got.ClientConfig.Service.Path, *gen.ClientConfig.Service.Path)
		}
		if !reflect.DeepEqual(got.Rules, gen.Rules) {
			t.Errorf("%s: chart rules %+v != generated %+v", name, got.Rules, gen.Rules)
		}
	}
}
