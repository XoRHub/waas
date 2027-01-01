package service

import (
	"context"
	"testing"

	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"sigs.k8s.io/controller-runtime/pkg/client"
	"sigs.k8s.io/controller-runtime/pkg/client/interceptor"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/model"
	waasv1alpha2 "github.com/xorhub/waas/operator/api/v1alpha2"
)

// TestSavesRefuseAStaleVersion: the three admin saves replace the whole
// spec, so one that says the version it was read at must not write over a
// change made since.
func TestSavesRefuseAStaleVersion(t *testing.T) {
	ctx := context.Background()
	admin := Actor{ID: "admin", Username: "admin", Role: "admin"}
	gov := newGovernanceFixture(t, nil, nil)
	cluster := gov.kube
	// What someone else does between the fetch of a save and its Update, once:
	// the fake cluster then refuses the stale resourceVersion.
	var race func()
	kube := interceptor.NewClient(cluster.(client.WithWatch), interceptor.Funcs{
		Update: func(ctx context.Context, c client.WithWatch, obj client.Object, opts ...client.UpdateOption) error {
			if now := race; now != nil {
				race = nil
				now()
			}
			return c.Update(ctx, obj, opts...)
		},
	})
	gov.kube = kube
	templates := NewTemplateService(kube, testNS, gov.audit, gov)
	// The fake cluster bumps no generation: the test does.
	meta := metav1.ObjectMeta{Name: "x", Namespace: testNS, UID: "first", Generation: 1}

	for name, tc := range map[string]struct {
		obj  client.Object
		save func(model.ObjectVersion) (model.ObjectVersion, error)
		// upserts: without a version, the save creates what is not there.
		upserts bool
	}{
		"template": {
			obj: &waasv1alpha2.WorkspaceTemplate{ObjectMeta: meta},
			save: func(read model.ObjectVersion) (model.ObjectVersion, error) {
				m, err := templates.Update(ctx, admin, "x", TemplateInput{
					ObjectVersion: read, DisplayName: "Mine", OS: "linux", Image: "reg/a:1",
					Protocols: []TemplateProtocolInput{{Name: "vnc", Port: 5901}},
				})
				if err != nil {
					return model.ObjectVersion{}, err
				}
				return m.ObjectVersion, nil
			},
		},
		"image": {
			obj: &waasv1alpha2.WorkspaceImage{ObjectMeta: meta},
			save: func(read model.ObjectVersion) (model.ObjectVersion, error) {
				in := registryImageInput(nil)
				in.ObjectVersion = read
				m, err := gov.AdminUpsertImage(ctx, admin, "x", in)
				if err != nil {
					return model.ObjectVersion{}, err
				}
				return m.ObjectVersion, nil
			},
			upserts: true,
		},
		"policy": {
			obj: &waasv1alpha2.WorkspacePolicy{ObjectMeta: meta},
			save: func(read model.ObjectVersion) (model.ObjectVersion, error) {
				m, err := gov.AdminUpsertPolicy(ctx, admin, "x", UpsertPolicyInput{ObjectVersion: read, Priority: 7})
				if err != nil {
					return model.ObjectVersion{}, err
				}
				return m.ObjectVersion, nil
			},
			upserts: true,
		},
	} {
		t.Run(name, func(t *testing.T) {
			must := func(err error) {
				t.Helper()
				if err != nil {
					t.Fatal(err)
				}
			}
			refused := func(read model.ObjectVersion) {
				t.Helper()
				if _, err := tc.save(read); !apierror.IsConflict(err) {
					t.Fatalf("a save of %+v must be refused with a 409, got %v", read, err)
				}
			}
			someoneWrites := func(bump int64) func() {
				return func() {
					must(cluster.Get(ctx, client.ObjectKeyFromObject(tc.obj), tc.obj))
					tc.obj.SetGeneration(tc.obj.GetGeneration() + bump)
					tc.obj.SetAnnotations(map[string]string{"touched": "true"})
					must(cluster.Update(ctx, tc.obj))
				}
			}
			again := tc.obj.DeepCopyObject().(client.Object)
			must(cluster.Create(ctx, tc.obj))

			read := model.ObjectVersion{UID: "first", Generation: 1}
			saved, err := tc.save(read)
			must(err)
			if saved != read {
				t.Fatalf("the save must answer the version stored, %+v, got %+v", read, saved)
			}

			// A write that leaves the spec alone (a catalog sync) is retried.
			race = someoneWrites(0)
			_, err = tc.save(read)
			must(err)
			// A change of it in that same window is not written over.
			race = someoneWrites(1)
			refused(read)
			refused(read)
			_, err = tc.save(model.ObjectVersion{UID: "first", Generation: 2})
			must(err)
			// No version: no check, as scripts do.
			_, err = tc.save(model.ObjectVersion{})
			must(err)

			// Created again under its name: the generation starts over.
			must(cluster.Delete(ctx, tc.obj))
			again.SetUID("second")
			must(cluster.Create(ctx, again))
			refused(read)

			// Gone, in that window then before the save: not created again by
			// the save of who had read it.
			race = func() { must(cluster.Delete(ctx, again)) }
			for range 2 {
				if _, err = tc.save(model.ObjectVersion{UID: "second", Generation: 1}); !apierror.IsNotFound(err) {
					t.Fatalf("a save of a deleted object must be a 404, got %v", err)
				}
			}
			if tc.upserts {
				_, err = tc.save(model.ObjectVersion{})
				must(err)
			}
		})
	}
}
