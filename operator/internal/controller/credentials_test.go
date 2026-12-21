package controller

import (
	"context"
	"errors"
	"fmt"
	"maps"
	"slices"
	"testing"

	appsv1 "k8s.io/api/apps/v1"
	corev1 "k8s.io/api/core/v1"
	apierrors "k8s.io/apimachinery/pkg/api/errors"
	"k8s.io/apimachinery/pkg/runtime/schema"
	ctrl "sigs.k8s.io/controller-runtime"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/fake"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	waasv1alpha1 "github.com/xorhub/waas/operator/api/v1alpha1"
	"github.com/xorhub/waas/operator/internal/protocol"
)

var (
	kasmCred    = protocol.Credential{Generated: true, SecretName: "waas-kasm-marc", EnvName: "VNC_PW", Label: "kasm"}
	desktopCred = protocol.Credential{Generated: true, SecretName: "waas-desktop-marc", EnvName: "WAAS_DESKTOP_PASSWORD", Label: "desktop"}
)

// credentialCase is one workspace shape and the generated credential it
// gets (zero value: none). The goldens pin the plain shapes byte-exact;
// this table adds the override env and the mixed-template corners.
type credentialCase struct {
	name     string
	tpl      func() *waasv1alpha1.WorkspaceTemplate
	override []corev1.EnvVar
	want     protocol.Credential
	// absent is an env name the desktop container must not carry at all.
	absent string
}

func credentialCases() []credentialCase {
	with := func(base func() *waasv1alpha1.WorkspaceTemplate, mut func(*waasv1alpha1.WorkspaceTemplate)) func() *waasv1alpha1.WorkspaceTemplate {
		return func() *waasv1alpha1.WorkspaceTemplate { tpl := base(); mut(tpl); return tpl }
	}
	// Grandfathered: admitted before kasmvnc became exclusive.
	mixed := with(kasmTemplate, func(tpl *waasv1alpha1.WorkspaceTemplate) {
		tpl.Spec.Protocols = append(tpl.Spec.Protocols, waasv1alpha1.WorkspaceProtocol{Name: "vnc", Port: 5901})
	})
	env := func(name string) func(*waasv1alpha1.WorkspaceTemplate) {
		return func(tpl *waasv1alpha1.WorkspaceTemplate) {
			tpl.Spec.Env = []corev1.EnvVar{{Name: name, Value: "static-pw"}}
		}
	}
	secretRef := func(i int) func(*waasv1alpha1.WorkspaceTemplate) {
		return func(tpl *waasv1alpha1.WorkspaceTemplate) { tpl.Spec.Protocols[i].CredentialsSecretRef = "my-creds" }
	}
	literal := func(name string) []corev1.EnvVar { return []corev1.EnvVar{{Name: name, Value: "tenant-pw"}} }
	// A legacy CR stored before the webhook refused valueFrom overrides.
	valueFrom := func(name string) []corev1.EnvVar {
		return []corev1.EnvVar{{Name: name, ValueFrom: &corev1.EnvVarSource{
			SecretKeyRef: &corev1.SecretKeySelector{LocalObjectReference: corev1.LocalObjectReference{Name: "other"}, Key: "k"},
		}}}
	}
	windows := with(linuxTemplate, func(tpl *waasv1alpha1.WorkspaceTemplate) {
		tpl.Spec.OS = waasv1alpha1.OSWindows
		tpl.Spec.Protocols = []waasv1alpha1.WorkspaceProtocol{{Name: "rdp", Port: 3389, Default: true}}
	})
	return []credentialCase{
		{name: "kasmvnc", tpl: kasmTemplate, want: kasmCred},
		{name: "kasmvnc, template VNC_PW", tpl: with(kasmTemplate, env("VNC_PW"))},
		{name: "kasmvnc, credentialsSecretRef", tpl: with(kasmTemplate, secretRef(0))},
		{name: "kasmvnc, override VNC_PW", tpl: kasmTemplate, override: literal("VNC_PW")},
		// Known bug, pinned (flip when fixed, see protocol.UnsanitizedEnv): the
		// predicate reads the override env UNSANITIZED, so the entry counts
		// as an explicit source although the pod never gets it.
		{name: "kasmvnc, override valueFrom VNC_PW (known bug, pinned)", tpl: kasmTemplate, override: valueFrom("VNC_PW"), absent: "VNC_PW"},
		{name: "kasmvnc, the other mechanism's env", tpl: with(kasmTemplate, env("WAAS_DESKTOP_PASSWORD")), want: kasmCred},
		{name: "vnc+rdp", tpl: desktopTemplate, want: desktopCred},
		{name: "legacy, no protocols block", tpl: linuxTemplate, want: desktopCred},
		{name: "vnc+rdp, template WAAS_DESKTOP_PASSWORD", tpl: with(desktopTemplate, env("WAAS_DESKTOP_PASSWORD"))},
		{name: "vnc+rdp, credentialsSecretRef on both", tpl: with(with(desktopTemplate, secretRef(0)), secretRef(1))},
		{name: "vnc+rdp, credentialsSecretRef on vnc only", tpl: with(desktopTemplate, secretRef(0)), want: desktopCred},
		{name: "vnc+rdp, override WAAS_DESKTOP_PASSWORD", tpl: desktopTemplate, override: literal("WAAS_DESKTOP_PASSWORD")},
		// Known bug, pinned: same as above, flip when fixed.
		{name: "vnc+rdp, override valueFrom WAAS_DESKTOP_PASSWORD (known bug, pinned)", tpl: desktopTemplate, override: valueFrom("WAAS_DESKTOP_PASSWORD"), absent: "WAAS_DESKTOP_PASSWORD"},
		{name: "vnc+rdp, the other mechanism's env", tpl: with(desktopTemplate, env("VNC_PW")), want: desktopCred},
		// The yield rule: desktop only yields when kasm GENERATES.
		{name: "kasmvnc+vnc", tpl: mixed, want: kasmCred},
		{name: "kasmvnc+vnc, template WAAS_DESKTOP_PASSWORD", tpl: with(mixed, env("WAAS_DESKTOP_PASSWORD")), want: kasmCred},
		{name: "kasmvnc+vnc, template VNC_PW", tpl: with(mixed, env("VNC_PW")), want: desktopCred},
		{name: "kasmvnc+vnc, kasmvnc credentialsSecretRef", tpl: with(mixed, secretRef(0)), want: desktopCred},
		{name: "kasmvnc+vnc, vnc credentialsSecretRef", tpl: with(mixed, secretRef(1)), want: kasmCred},
		{name: "windows rdp", tpl: windows},
		{name: "windows legacy", tpl: with(windows, func(tpl *waasv1alpha1.WorkspaceTemplate) { tpl.Spec.Protocols = nil })},
	}
}

func (tc credentialCase) workspace(tpl *waasv1alpha1.WorkspaceTemplate) *waasv1alpha1.Workspace {
	ws := workspace()
	ws.Spec.TemplateRef = tpl.Name
	if tc.override != nil {
		ws.Spec.Overrides = &waasv1alpha1.WorkspaceOverrides{Env: tc.override}
	}
	return ws
}

// What a reconcile produces for each shape: the two Secrets or none, and
// the secretKeyRef as the desktop container's LAST env entry.
func TestReconcileGeneratesAtMostOneCredential(t *testing.T) {
	for _, tc := range credentialCases() {
		t.Run(tc.name, func(t *testing.T) {
			tpl := tc.tpl()
			ws := tc.workspace(tpl)
			r, c := newFixture(t, tpl, ws)
			r.KubeVirtAvailable = true
			ctx := context.Background()
			reconcile(t, r, ws)

			secrets := &corev1.SecretList{}
			if err := c.List(ctx, secrets); err != nil {
				t.Fatal(err)
			}
			var got, want []string
			for _, s := range secrets.Items {
				got = append(got, s.Namespace+"/"+s.Name)
			}
			if tc.want.Generated {
				want = []string{"default/" + tc.want.SecretName, "default/ws-marc"}
			}
			slices.Sort(got)
			if !slices.Equal(got, want) {
				t.Fatalf("secrets = %v, want %v", got, want)
			}

			if tpl.Spec.OS == waasv1alpha1.OSWindows {
				return // a VM: no pod env
			}
			dep := &appsv1.Deployment{}
			if err := c.Get(ctx, computeKey(ws), dep); err != nil {
				t.Fatal(err)
			}
			env := dep.Spec.Template.Spec.Containers[0].Env
			var fromPodCopy []corev1.EnvVar
			for _, e := range env {
				if e.ValueFrom != nil && e.ValueFrom.SecretKeyRef != nil && e.ValueFrom.SecretKeyRef.Name == "ws-marc" {
					fromPodCopy = append(fromPodCopy, e)
				}
				if e.Name == tc.absent && tc.absent != "" {
					t.Fatalf("%s must not reach the pod, got %+v", tc.absent, e)
				}
			}
			if !tc.want.Generated {
				if len(fromPodCopy) != 0 {
					t.Fatalf("no generated password expected, got %+v", fromPodCopy)
				}
				return
			}
			last := env[len(env)-1]
			if len(fromPodCopy) != 1 || last.Name != tc.want.EnvName || last.ValueFrom == nil ||
				last.ValueFrom.SecretKeyRef == nil || last.ValueFrom.SecretKeyRef.Name != "ws-marc" || last.ValueFrom.SecretKeyRef.Key != "password" {
				t.Fatalf("want %s from the pod copy as the last env entry, got %+v", tc.want.EnvName, env)
			}
		})
	}
}

// Switching a template from kasmvnc to vnc: the operator never deletes the
// old resolver copy (it lives until the CR does, by owner reference), the
// shared pod copy moves to the new password and the desktop one is generated.
func TestReconcileProtocolSwitchKeepsStaleResolver(t *testing.T) {
	tpl := kasmTemplate()
	ws := workspace()
	ws.Spec.TemplateRef = tpl.Name
	r, c := newFixture(t, tpl, ws)
	ctx := context.Background()
	get := func(ns, name string) *corev1.Secret {
		t.Helper()
		s := &corev1.Secret{}
		if err := c.Get(ctx, client.ObjectKey{Namespace: ns, Name: name}, s); err != nil {
			t.Fatal(err)
		}
		return s
	}

	reconcile(t, r, ws)
	kasmPW := secretPassword(get("default", "waas-kasm-marc"))
	if secretPassword(get("default", "ws-marc")) != kasmPW {
		t.Fatal("pod copy must carry the kasm password before the switch")
	}

	if err := c.Get(ctx, client.ObjectKeyFromObject(tpl), tpl); err != nil {
		t.Fatal(err)
	}
	tpl.Spec.Protocols = desktopTemplate().Spec.Protocols
	if err := c.Update(ctx, tpl); err != nil {
		t.Fatal(err)
	}
	reconcile(t, r, ws)

	stale := get("default", "waas-kasm-marc")
	if secretPassword(stale) != kasmPW || len(stale.OwnerReferences) != 1 {
		t.Fatalf("stale kasm resolver must stay untouched and owned, got %+v", stale)
	}
	desktopPW := secretPassword(get("default", "waas-desktop-marc"))
	if desktopPW == "" || desktopPW == kasmPW {
		t.Fatalf("desktop password must be generated and new, got %q", desktopPW)
	}
	if got := secretPassword(get("default", "ws-marc")); got != desktopPW {
		t.Fatalf("pod copy = %q, want the desktop password %q", got, desktopPW)
	}
}

// failingSecretClient makes one Secret call fail: fail gets the verb and
// the Secret's name, and returns nil to let the call through.
func failingSecretClient(t *testing.T, fail func(verb, name string) error, objs ...client.Object) *WorkspaceReconciler {
	t.Helper()
	intercept := func(verb, name string, obj client.Object, next func() error) error {
		if _, ok := obj.(*corev1.Secret); ok {
			if err := fail(verb, name); err != nil {
				return err
			}
		}
		return next()
	}
	c := fake.NewClientBuilder().
		WithScheme(newScheme(t)).
		WithObjects(objs...).
		WithStatusSubresource(&waasv1alpha1.Workspace{}).
		WithInterceptorFuncs(interceptor.Funcs{
			Get: func(ctx context.Context, cl client.WithWatch, key client.ObjectKey, obj client.Object, opts ...client.GetOption) error {
				return intercept("get", key.Name, obj, func() error { return cl.Get(ctx, key, obj, opts...) })
			},
			Create: func(ctx context.Context, cl client.WithWatch, obj client.Object, opts ...client.CreateOption) error {
				return intercept("create", obj.GetName(), obj, func() error { return cl.Create(ctx, obj, opts...) })
			},
			Update: func(ctx context.Context, cl client.WithWatch, obj client.Object, opts ...client.UpdateOption) error {
				return intercept("update", obj.GetName(), obj, func() error { return cl.Update(ctx, obj, opts...) })
			},
		}).
		Build()
	return &WorkspaceReconciler{Client: c, Probe: func(string) error { return nil }}
}

// credentialFailure is one failing Secret call and the error text it
// must surface, %[1]s being the credential's label and %[2]s its
// resolver Secret name.
type credentialFailure struct {
	name string
	// fail builds the hook; resolver is the resolver Secret's name.
	fail func(resolver string) func(verb, name string) error
	// stalePodCopy seeds a pod copy whose password drifted.
	stalePodCopy bool
	want         string
}

func credentialFailures() []credentialFailure {
	boom := errors.New("boom")
	on := func(verb string, pod bool) func(string) func(string, string) error {
		return func(resolver string) func(string, string) error {
			return func(v, name string) error {
				if v == verb && (name == resolver) != pod {
					return boom
				}
				return nil
			}
		}
	}
	return []credentialFailure{
		{name: "fetching", fail: on("get", false), want: "fetching %[1]s secret %[2]s: boom"},
		{name: "creating", fail: on("create", false), want: "creating %[1]s secret %[2]s: boom"},
		{name: "re-fetching after a lost create race", fail: func(resolver string) func(string, string) error {
			raced := false
			return func(verb, name string) error {
				switch {
				case name != resolver:
					return nil
				case verb == "create":
					raced = true
					return apierrors.NewAlreadyExists(schema.GroupResource{Resource: "secrets"}, name)
				case raced:
					return boom
				}
				return nil
			}
		}, want: "re-fetching %[1]s secret: boom"},
		{name: "fetching the pod copy", fail: on("get", true), want: "fetching %[1]s pod secret ws-marc: boom"},
		{name: "creating the pod copy", fail: on("create", true), want: "creating %[1]s pod secret ws-marc: boom"},
		{name: "syncing the pod copy", fail: on("update", true), stalePodCopy: true, want: "syncing %[1]s pod secret ws-marc: boom"},
	}
}

func stalePodCopy() *corev1.Secret {
	s := &corev1.Secret{StringData: map[string]string{"password": "stale"}}
	s.Namespace, s.Name = "default", "ws-marc"
	return s
}

// The error texts name the mechanism ("kasm secret", "desktop secret"):
// they are what an operator greps the logs for.
func TestReconcileCredentialErrorTexts(t *testing.T) {
	for _, mech := range []struct {
		tpl  func() *waasv1alpha1.WorkspaceTemplate
		cred protocol.Credential
	}{{kasmTemplate, kasmCred}, {desktopTemplate, desktopCred}} {
		for _, f := range credentialFailures() {
			t.Run(mech.cred.Label+" "+f.name, func(t *testing.T) {
				tpl := mech.tpl()
				ws := workspace()
				ws.Spec.TemplateRef = tpl.Name
				objs := []client.Object{tpl, ws}
				if f.stalePodCopy {
					objs = append(objs, stalePodCopy())
				}
				r := failingSecretClient(t, f.fail(mech.cred.SecretName), objs...)
				_, err := r.Reconcile(context.Background(), ctrl.Request{NamespacedName: client.ObjectKeyFromObject(ws)})
				want := "reconciling workspace marc: " + fmt.Sprintf(f.want, mech.cred.Label, mech.cred.SecretName)
				if err == nil || err.Error() != want {
					t.Fatalf("error = %v, want %q", err, want)
				}
			})
		}
	}
}

// The choice itself, without a cluster: the first driver that asks for a
// generated password wins, in registry order (kasmvnc before vnc/rdp).
func TestGeneratedCredential(t *testing.T) {
	for _, tc := range credentialCases() {
		t.Run(tc.name, func(t *testing.T) {
			tpl := tc.tpl()
			if got := generatedCredential((&WorkspaceReconciler{}).enabledDrivers(tpl), tc.workspace(tpl), tpl); got != tc.want {
				t.Fatalf("generatedCredential = %+v, want %+v", got, tc.want)
			}
		})
	}
}

// ensureCredential only reads the Credential it is handed: a made-up one
// lands under its own name, next to the CR and in the compute namespace.
func TestEnsureCredential(t *testing.T) {
	cred := protocol.Credential{Generated: true, SecretName: "waas-foo-marc", EnvName: "FOO_PW", Label: "foo"}
	ctx := context.Background()

	for name, ws := range map[string]*waasv1alpha1.Workspace{"local": workspace(), "placed": placedWorkspace()} {
		t.Run(name, func(t *testing.T) {
			r, c := newFixture(t, ws)
			get := func(key client.ObjectKey) *corev1.Secret {
				t.Helper()
				s := &corev1.Secret{}
				if err := c.Get(ctx, key, s); err != nil {
					t.Fatal(err)
				}
				if !maps.Equal(s.Labels, workspaceLabels(ws)) || len(s.Annotations) != 0 || len(s.Data)+len(s.StringData) != 1 {
					t.Fatalf("secret %s: unexpected labels, annotations or keys: %+v", key, s)
				}
				return s
			}
			for range 2 { // the second pass must not rotate
				if err := r.ensureCredential(ctx, ws, cred); err != nil {
					t.Fatal(err)
				}
			}
			resolver := get(client.ObjectKey{Namespace: "default", Name: "waas-foo-marc"})
			password := secretPassword(resolver)
			if !generatedPassword.MatchString(password) || len(resolver.OwnerReferences) != 1 {
				t.Fatalf("resolver copy: want a generated password and the workspace as owner, got %+v", resolver)
			}
			podCopy := get(computeKey(ws))
			// No owner reference across namespaces: the teardown sweeps it.
			wantOwners := 1
			if name == "placed" {
				wantOwners = 0
			}
			if secretPassword(podCopy) != password || len(podCopy.OwnerReferences) != wantOwners {
				t.Fatalf("pod copy: want the resolver's password and %d owner(s), got %+v", wantOwners, podCopy)
			}
			secrets := &corev1.SecretList{}
			if err := c.List(ctx, secrets); err != nil || len(secrets.Items) != 2 {
				t.Fatalf("want exactly the two copies, got %d (%v)", len(secrets.Items), err)
			}

			podCopy.Data = map[string][]byte{"password": []byte("tampered")}
			if err := c.Update(ctx, podCopy); err != nil {
				t.Fatal(err)
			}
			if err := r.ensureCredential(ctx, ws, cred); err != nil {
				t.Fatal(err)
			}
			if secretPassword(get(computeKey(ws))) != password {
				t.Fatal("pod copy must converge on the resolver copy")
			}
		})
	}

	t.Run("not generated", func(t *testing.T) {
		r, c := newFixture(t, workspace())
		notGenerated := cred
		notGenerated.Generated = false
		if err := r.ensureCredential(ctx, workspace(), notGenerated); err != nil {
			t.Fatal(err)
		}
		secrets := &corev1.SecretList{}
		if err := c.List(ctx, secrets); err != nil || len(secrets.Items) != 0 {
			t.Fatalf("want no secret, got %d (%v)", len(secrets.Items), err)
		}
	})

	for _, f := range credentialFailures() {
		t.Run(f.name, func(t *testing.T) {
			objs := []client.Object{workspace()}
			if f.stalePodCopy {
				objs = append(objs, stalePodCopy())
			}
			r := failingSecretClient(t, f.fail(cred.SecretName), objs...)
			err := r.ensureCredential(ctx, workspace(), cred)
			if want := fmt.Sprintf(f.want, cred.Label, cred.SecretName); err == nil || err.Error() != want {
				t.Fatalf("error = %v, want %q", err, want)
			}
		})
	}
}
