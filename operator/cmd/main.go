package main

import (
	"flag"
	"os"
	"strings"

	corev1 "k8s.io/api/core/v1"
	"k8s.io/apimachinery/pkg/runtime"
	utilruntime "k8s.io/apimachinery/pkg/util/runtime"
	"k8s.io/client-go/discovery"
	clientgoscheme "k8s.io/client-go/kubernetes/scheme"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/healthz"
	"sigs.k8s.io/controller-runtime/pkg/log/zap"
	ctrlmetrics "sigs.k8s.io/controller-runtime/pkg/metrics"
	metricsserver "sigs.k8s.io/controller-runtime/pkg/metrics/server"
	"sigs.k8s.io/controller-runtime/pkg/webhook"

	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
	"github.com/xorhub/waas/operator/internal/controller"
	"github.com/xorhub/waas/operator/internal/kubevirt"
	waasmetrics "github.com/xorhub/waas/operator/internal/metrics"
	"github.com/xorhub/waas/operator/internal/protocol"
	webhookv1alpha2 "github.com/xorhub/waas/operator/internal/webhook/v1alpha2"
	"github.com/xorhub/waas/operator/pkg/metakeys"
	"github.com/xorhub/waas/operator/pkg/naming"
	"github.com/xorhub/waas/operator/pkg/policy"
)

var (
	scheme   = runtime.NewScheme()
	setupLog = ctrl.Log.WithName("setup")
)

func init() {
	utilruntime.Must(clientgoscheme.AddToScheme(scheme))
	utilruntime.Must(waasv1alpha2.AddToScheme(scheme))
}

func main() {
	var metricsAddr, probeAddr string
	var enableLeaderElection bool
	flag.StringVar(&metricsAddr, "metrics-bind-address", ":8080", "The address the metric endpoint binds to.")
	flag.StringVar(&probeAddr, "health-probe-bind-address", ":8081", "The address the probe endpoint binds to.")
	flag.BoolVar(&enableLeaderElection, "leader-elect", false, "Enable leader election for controller manager.")
	opts := zap.Options{Development: false}
	opts.BindFlags(flag.CommandLine)
	flag.Parse()

	ctrl.SetLogger(zap.New(zap.UseFlagOptions(&opts)))

	restConfig := ctrl.GetConfigOrDie()

	dc, err := discovery.NewDiscoveryClientForConfig(restConfig)
	if err == nil {
		err = checkCRDsServed(dc)
	}
	if err != nil {
		setupLog.Error(err, "WaaS CRD check failed — refusing to start")
		os.Exit(1)
	}

	kubeVirtAvailable, err := kubevirt.Detect(restConfig)
	if err != nil {
		setupLog.Error(err, "unable to probe for KubeVirt; assuming unavailable")
		kubeVirtAvailable = false
	}
	setupLog.Info("KubeVirt detection complete", "available", kubeVirtAvailable)

	mgr, err := ctrl.NewManager(restConfig, ctrl.Options{
		Scheme:                 scheme,
		Metrics:                metricsserver.Options{BindAddress: metricsAddr},
		WebhookServer:          webhook.NewServer(webhook.Options{Port: 9443}),
		HealthProbeBindAddress: probeAddr,
		LeaderElection:         enableLeaderElection,
		LeaderElectionID:       "waas-operator.waas.xorhub.io",
		Client: client.Options{
			Cache: &client.CacheOptions{
				// The operator only touches its own per-workspace kasm
				// credential Secrets and config ConfigMaps, but a cached
				// read would spin up an informer over EVERY such object
				// in the cluster. Read them straight from the API.
				DisableFor: []client.Object{&corev1.Secret{}, &corev1.ConfigMap{}},
			},
		},
	})
	if err != nil {
		setupLog.Error(err, "unable to start manager")
		os.Exit(1)
	}

	// Fleet gauges (workspaces by phase, drifted count) are computed at
	// scrape time from the manager's cache — see internal/metrics.
	ctrlmetrics.Registry.MustRegister(waasmetrics.NewWorkspaceCollector(mgr.GetClient()))

	// Operator-wide placement pattern (precedence: template pattern >
	// this > built-in per-user "waas-{user}"). An invalid pattern is a refusal
	// to start, NOT a silent fallback: an operator placing workloads
	// differently from what GitOps declares would be an invisible drift.
	// Changing it only affects NEW workspaces (spec.targetNamespace is
	// frozen at creation).
	defaultNamespacePattern := os.Getenv("WAAS_DEFAULT_NAMESPACE_PATTERN")
	if defaultNamespacePattern != "" {
		if err := naming.ValidatePattern(defaultNamespacePattern); err != nil {
			setupLog.Error(err, "invalid WAAS_DEFAULT_NAMESPACE_PATTERN — refusing to start",
				"pattern", defaultNamespacePattern)
			os.Exit(1)
		}
	}
	// Platform Pod Security defaults of operator-created namespaces: same
	// refusal to start on an unknown level.
	defaultPodSecurity, err := policy.PodSecurityFromEnv()
	if err != nil {
		setupLog.Error(err, "invalid Pod Security defaults — refusing to start")
		os.Exit(1)
	}
	setupLog.Info("workspace placement configured",
		"defaultNamespacePattern", naming.EffectivePattern("", defaultNamespacePattern),
		"defaultPodSecurity", defaultPodSecurity)
	setupLog.Info("metadata denylist configured", "entries", metakeys.Denylist())

	// Where guacd/wwt run (the release namespace, injected by the chart
	// via the downward API): the default-deny ingress of placed workload
	// namespaces must let it in, or placed desktops become unreachable
	// through the proxy. A missing env falls back to the operator's OWN
	// namespace (guacd is chart-co-located with the operator) — an
	// operator deployed without the env must not stamp policies that lock
	// the proxy out of every placed namespace.
	platformNamespace := os.Getenv("WAAS_PLATFORM_NAMESPACE")
	if platformNamespace == "" {
		platformNamespace = ownNamespace()
		if platformNamespace == "" {
			setupLog.Info("WARNING: platform namespace unknown (no WAAS_PLATFORM_NAMESPACE, not in-cluster); " +
				"placed namespaces will only admit ingress from the CR namespace")
		}
	}
	setupLog.Info("platform namespace resolved", "namespace", platformNamespace)

	// Default-deny egress on placed namespaces: hardened by default, and
	// fail-closed — a missing env falls back to the hardened default
	// (enabled, internet minus IMDS/RFC1918), only explicit values loosen
	// it. An unparseable bool or CIDR is a refusal to start, like the
	// placement pattern above: an operator silently running with a
	// different egress posture than what GitOps declares would be an
	// invisible security drift.
	desktopEgress, err := controller.DesktopEgressFromEnv()
	if err != nil {
		setupLog.Error(err, "invalid desktop egress configuration — refusing to start")
		os.Exit(1)
	}
	if desktopEgress.Enabled && desktopEgress.AllowInternet && len(desktopEgress.BlockedCIDRs) == 0 {
		setupLog.Info("WARNING: desktop egress allows the WHOLE internet (empty blocked CIDR list) — " +
			"the cloud IMDS and internal ranges are reachable from tenant desktops")
	}
	setupLog.Info("desktop egress policy configured",
		"enabled", desktopEgress.Enabled, "allowInternet", desktopEgress.AllowInternet,
		"blockedCIDRs", desktopEgress.BlockedCIDRs, "extraAllowedCIDRs", desktopEgress.ExtraAllowedCIDRs)

	// waas-agent image, from the chart; empty = no agent anywhere. The
	// rest of its configuration is each template's (protocols[].agent).
	agentCfg := protocol.AgentConfig{Image: os.Getenv("WAAS_AGENT_IMAGE")}
	setupLog.Info("waas-agent configured", "image", agentCfg.Image)

	if err := (&controller.WorkspaceReconciler{
		Client:            mgr.GetClient(),
		APIReader:         mgr.GetAPIReader(),
		KubeVirtAvailable: kubeVirtAvailable,
		// Reconcilers expect record.EventRecorder; migrating to the new
		// events API is a controller-runtime-wide change, not done here.
		Recorder: mgr.GetEventRecorderFor("waas-operator"), //nolint:staticcheck // SA1019

		PlatformNamespace:       platformNamespace,
		DesktopEgress:           desktopEgress,
		DefaultNamespacePattern: defaultNamespacePattern,
		DefaultPodSecurity:      defaultPodSecurity,
		Agent:                   agentCfg,
	}).SetupWithManager(mgr); err != nil {
		setupLog.Error(err, "unable to create controller", "controller", "Workspace")
		os.Exit(1)
	}

	// The namespace janitor is an internal mechanism of this same manager
	// (no extra deployment): it reclaims empty DeleteWhenEmpty namespaces
	// once their content is ACTUALLY gone — the workspace finalizer cannot
	// decide that synchronously (pvc-protection, pod grace periods).
	// It also reclaims the empty personal namespaces of deleted accounts,
	// from the markers the api-server leaves next to the Workspace CRs.
	// The chart names that namespace; without it, it is the platform's.
	workspacesNamespace := os.Getenv("WAAS_WORKSPACES_NAMESPACE")
	if workspacesNamespace == "" {
		workspacesNamespace = platformNamespace
	}
	if err := (&controller.NamespaceJanitor{
		Client:            mgr.GetClient(),
		KubeVirtAvailable: kubeVirtAvailable,
		Recorder:          mgr.GetEventRecorderFor("waas-operator"), //nolint:staticcheck // SA1019: see above
		MarkerNamespace:   workspacesNamespace,
	}).SetupWithManager(mgr); err != nil {
		setupLog.Error(err, "unable to create controller", "controller", "NamespaceJanitor")
		os.Exit(1)
	}

	if os.Getenv("ENABLE_WEBHOOKS") != "false" {
		// Governance wiring (see internal/webhook): WAAS_TRUSTED_WRITERS
		// lists the SAs whose spec.owner/identity annotations are believed
		// (the api-server); WAAS_POLICY_BYPASS lists users/groups exempt
		// from policy (GitOps applier, break-glass admins). Both are set
		// by the Helm chart; empty trusted-writers means even the
		// api-server is treated as an untrusted caller — fail closed.
		trustedWriters := splitEnvList(os.Getenv("WAAS_TRUSTED_WRITERS"))
		bypassSubjects := splitEnvList(os.Getenv("WAAS_POLICY_BYPASS"))
		if len(bypassSubjects) == 0 {
			bypassSubjects = []string{"system:masters"}
		}
		setupLog.Info("workspace governance configured",
			"trustedWriters", trustedWriters, "bypassSubjects", bypassSubjects)
		if err := webhookv1alpha2.SetupWorkspaceWebhookWithManager(mgr, kubeVirtAvailable, trustedWriters, bypassSubjects, defaultNamespacePattern); err != nil {
			setupLog.Error(err, "unable to create webhook", "webhook", "Workspace")
			os.Exit(1)
		}
		if err := webhookv1alpha2.SetupWorkspaceTemplateWebhookWithManager(mgr); err != nil {
			setupLog.Error(err, "unable to create webhook", "webhook", "WorkspaceTemplate")
			os.Exit(1)
		}
	}

	if err := mgr.AddHealthzCheck("healthz", healthz.Ping); err != nil {
		setupLog.Error(err, "unable to set up health check")
		os.Exit(1)
	}
	if err := mgr.AddReadyzCheck("readyz", healthz.Ping); err != nil {
		setupLog.Error(err, "unable to set up ready check")
		os.Exit(1)
	}

	setupLog.Info("starting manager")
	if err := mgr.Start(ctrl.SetupSignalHandler()); err != nil {
		setupLog.Error(err, "problem running manager")
		os.Exit(1)
	}
}

// ownNamespace reads the namespace this operator runs in from the
// serviceaccount mount. Empty outside a cluster (local dev runs beside
// the CRs, where the CR-namespace ingress peer already covers the proxy).
func ownNamespace() string {
	b, err := os.ReadFile("/var/run/secrets/kubernetes.io/serviceaccount/namespace")
	if err != nil {
		return ""
	}
	return strings.TrimSpace(string(b))
}

// splitEnvList parses a comma-separated env value, trimming blanks.
func splitEnvList(s string) []string {
	var out []string
	for _, p := range strings.Split(s, ",") {
		if p = strings.TrimSpace(p); p != "" {
			out = append(out, p)
		}
	}
	return out
}
