package selkies

import (
	"crypto"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"fmt"
	"math/big"
	"strings"
	"time"

	shared "github.com/xorhub/waas/shared/selkies"
	corev1 "k8s.io/api/core/v1"
	metav1 "k8s.io/apimachinery/pkg/apis/meta/v1"
	"k8s.io/apimachinery/pkg/util/validation"
	"k8s.io/utils/ptr"
)

// NewCredentials makes an immutable Secret for an isolated streamer generation.
// The API server must authenticate this generation's exact endpoint separately;
// a certificate valid for a Service name does not prove which pod answered.
func NewCredentials(namespace, name, hostname string, ca *x509.Certificate, signer crypto.Signer, now time.Time) (*corev1.Secret, error) {
	service, hasNamespace := strings.CutSuffix(hostname, "."+namespace+".svc.cluster.local")
	if len(validation.IsDNS1123Label(namespace)) != 0 || len(validation.IsDNS1123Subdomain(name)) != 0 ||
		!hasNamespace || len(validation.IsDNS1123Label(service)) != 0 {
		return nil, fmt.Errorf("invalid selkies namespaced TLS identity")
	}
	if ca == nil || !ca.IsCA || ca.KeyUsage&x509.KeyUsageCertSign == 0 || signer == nil ||
		now.Before(ca.NotBefore) || !now.Before(ca.NotAfter) {
		return nil, fmt.Errorf("selkies requires a valid signing authority")
	}
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		return nil, fmt.Errorf("generate selkies TLS key: %w", err)
	}
	serial, err := rand.Int(rand.Reader, new(big.Int).Lsh(big.NewInt(1), 128))
	if err != nil {
		return nil, fmt.Errorf("generate selkies certificate serial: %w", err)
	}
	if serial.Sign() == 0 {
		serial.SetInt64(1)
	}
	cert := &x509.Certificate{
		SerialNumber: serial, Subject: pkix.Name{CommonName: hostname}, DNSNames: []string{hostname},
		NotBefore: now.Add(-time.Minute), NotAfter: now.Add(72 * time.Hour),
		KeyUsage: x509.KeyUsageDigitalSignature, ExtKeyUsage: []x509.ExtKeyUsage{x509.ExtKeyUsageServerAuth},
	}
	if cert.NotBefore.Before(ca.NotBefore) {
		cert.NotBefore = ca.NotBefore
	}
	if cert.NotAfter.After(ca.NotAfter) {
		cert.NotAfter = ca.NotAfter
	}
	der, err := x509.CreateCertificate(rand.Reader, cert, ca, key.Public(), signer)
	if err != nil {
		return nil, fmt.Errorf("sign selkies TLS identity: %w", err)
	}
	privateDER, err := x509.MarshalPKCS8PrivateKey(key)
	if err != nil {
		return nil, fmt.Errorf("encode selkies TLS key: %w", err)
	}
	control, err := shared.NewToken()
	if err != nil {
		return nil, fmt.Errorf("create selkies master token: %w", err)
	}
	return &corev1.Secret{
		ObjectMeta: metav1.ObjectMeta{Name: name, Namespace: namespace, Labels: map[string]string{ManagedLabel: "true"}},
		Immutable:  ptr.To(true), Type: corev1.SecretTypeOpaque,
		Data: map[string][]byte{
			"master-token": []byte(control),
			"tls.crt":      pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
			"tls.key":      pem.EncodeToMemory(&pem.Block{Type: "PRIVATE KEY", Bytes: privateDER}),
		},
	}, nil
}
