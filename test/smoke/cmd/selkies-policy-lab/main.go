// selkies-policy-lab prints the same ingress rule spec as the production
// operator, instantiated for a disposable CNI smoke workspace.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"os"

	"github.com/xorhub/waas/operator/pkg/selkies"
	netv1 "k8s.io/api/networking/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
)

func main() {
	workspace := flag.String("workspace", "", "disposable workspace namespace")
	platform := flag.String("platform", "", "disposable release namespace")
	release := flag.String("release", "", "disposable release name")
	flag.Parse()
	spec, err := selkies.IngressSpec(map[string]string{"app": "fake-streamer"}, *platform, *release, false)
	if err != nil || *workspace == "" {
		fmt.Fprintln(os.Stderr, "test requires explicit workspace, platform and release names")
		os.Exit(1)
	}
	obj := netv1.NetworkPolicy{
		TypeMeta:   metav1.TypeMeta{APIVersion: "networking.k8s.io/v1", Kind: "NetworkPolicy"},
		ObjectMeta: metav1.ObjectMeta{Name: "selkies-only", Namespace: *workspace},
		Spec:       spec,
	}
	if err := json.NewEncoder(os.Stdout).Encode(obj); err != nil {
		fmt.Fprintln(os.Stderr, "could not encode fixture policy")
		os.Exit(1)
	}
}
