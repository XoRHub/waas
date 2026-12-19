package selkies

import (
	"bytes"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/tls"
	"crypto/x509"
	"math/big"
	"testing"
	"time"
)

func TestNewCredentialsPinsServerIdentityAndSeparatesGenerations(t *testing.T) {
	now := time.Now()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	caTemplate := &x509.Certificate{
		SerialNumber: big.NewInt(123), IsCA: true, BasicConstraintsValid: true, KeyUsage: x509.KeyUsageCertSign,
		NotBefore: now.Add(-time.Hour), NotAfter: now.Add(time.Hour),
	}
	der, err := x509.CreateCertificate(rand.Reader, caTemplate, caTemplate, key.Public(), key)
	if err != nil {
		t.Fatal(err)
	}
	ca, err := x509.ParseCertificate(der)
	if err != nil {
		t.Fatal(err)
	}
	host := "desk.lab.svc.cluster.local"
	a, err := NewCredentials("lab", "desk-a", host, ca, key, now)
	if err != nil {
		t.Fatal(err)
	}
	b, err := NewCredentials("lab", "desk-b", host, ca, key, now)
	if err != nil {
		t.Fatal(err)
	}
	if !*a.Immutable || a.Namespace != "lab" || a.Name != "desk-a" ||
		len(a.Data["master-token"]) != 43 || bytes.Equal(a.Data["master-token"], b.Data["master-token"]) {
		t.Fatal("each generation needs a distinct immutable credential")
	}
	pair, err := tls.X509KeyPair(a.Data["tls.crt"], a.Data["tls.key"])
	if err != nil {
		t.Fatal(err)
	}
	leaf, err := x509.ParseCertificate(pair.Certificate[0])
	if err != nil {
		t.Fatal(err)
	}
	roots := x509.NewCertPool()
	roots.AddCert(ca)
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, DNSName: host, CurrentTime: now}); err != nil {
		t.Fatal(err)
	}
	if _, err := leaf.Verify(x509.VerifyOptions{Roots: roots, DNSName: "other.lab.svc.cluster.local", CurrentTime: now}); err == nil {
		t.Fatal("certificate must not match another workspace")
	}
	if leaf.NotAfter.After(ca.NotAfter) {
		t.Fatal("leaf must not outlive its signing authority")
	}
	if _, err := NewCredentials("lab", "desk-a", "desk.another.svc.cluster.local", ca, key, now); err == nil {
		t.Fatal("invalid namespace binding accepted")
	}
}
