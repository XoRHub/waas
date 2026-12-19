package selkies

import (
	"bytes"
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"errors"
	"net"
	"net/http"
	"net/netip"
	"net/url"
	"regexp"
	"strings"
	"time"

	"golang.org/x/net/publicsuffix"
)

var (
	sessionID = regexp.MustCompile(`^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$`)
	dnsLabel  = regexp.MustCompile(`^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$`)
)

func ValidSessionID(s string) bool  { return sessionID.MatchString(s) }
func ValidCredential(s string) bool { return validToken(s) }

// ViewerOrigins enforces a distinct per-session origin within the portal's
// registrable site; cross-site iframe cookies are not a supported deployment.
func ViewerOrigins(streaming, portal string) (string, error) {
	var hosts []string
	for _, raw := range []string{streaming, portal} {
		u, err := url.Parse(raw)
		if err != nil || u.Scheme != "https" || u.Host == "" || raw != "https://"+u.Host || u.Host != u.Hostname() {
			return "", errors.New("canonical HTTPS viewer and portal origins are required")
		}
		for _, label := range strings.Split(u.Host, ".") {
			if !dnsLabel.MatchString(label) {
				return "", errors.New("invalid viewer DNS origin")
			}
		}
		hosts = append(hosts, u.Host)
	}
	zone, site := hosts[0], hosts[1]
	a, e1 := publicsuffix.EffectiveTLDPlusOne(zone)
	b, e2 := publicsuffix.EffectiveTLDPlusOne(site)
	if e1 != nil || e2 != nil || a != b || zone == a || site == zone || strings.HasSuffix(site, "."+zone) {
		return "", errors.New("viewer zone must be separate and same-site with the portal")
	}
	return zone, nil
}

// Endpoint is private API data. In particular it never contains the
// streamer's master token or either private signing key.
type Endpoint struct {
	DNSName string `json:"dnsName"`
	IP      string `json:"ip"`
	LeafPEM string `json:"leafPem"`
}

// PinnedTransport connects only to the API-validated IP and exact leaf.
// No proxy, redirects, service DNS or client-provided destination is used.
func (e Endpoint) PinnedTransport() (*url.URL, *http.Transport, error) {
	bad := errors.New("invalid managed Selkies endpoint")
	ip, err := netip.ParseAddr(e.IP)
	if err != nil || !ip.IsGlobalUnicast() || ip.Zone() != "" || !strings.HasSuffix(e.DNSName, ".svc.cluster.local") {
		return nil, nil, bad
	}
	parts := strings.Split(strings.TrimSuffix(e.DNSName, ".svc.cluster.local"), ".")
	if len(parts) != 2 || !dnsLabel.MatchString(parts[0]) || !dnsLabel.MatchString(parts[1]) {
		return nil, nil, bad
	}
	block, rest := pem.Decode([]byte(e.LeafPEM))
	if block == nil || block.Type != "CERTIFICATE" || strings.TrimSpace(string(rest)) != "" {
		return nil, nil, bad
	}
	leaf, err := x509.ParseCertificate(block.Bytes)
	now := time.Now()
	if err != nil || leaf.VerifyHostname(e.DNSName) != nil || !now.Before(leaf.NotAfter) || now.Before(leaf.NotBefore) {
		return nil, nil, bad
	}
	roots := x509.NewCertPool()
	roots.AddCert(leaf)
	address := net.JoinHostPort(e.DNSName, "8080")
	dial := net.Dialer{Timeout: 2 * time.Second}
	transport := &http.Transport{
		DisableKeepAlives: true,
		DialContext: func(ctx context.Context, network, addr string) (net.Conn, error) {
			if network != "tcp" || addr != address {
				return nil, bad
			}
			return dial.DialContext(ctx, network, net.JoinHostPort(ip.String(), "8080"))
		},
		TLSHandshakeTimeout:   2 * time.Second,
		ResponseHeaderTimeout: 4 * time.Second,
		TLSClientConfig: &tls.Config{MinVersion: tls.VersionTLS12, RootCAs: roots, ServerName: e.DNSName,
			VerifyConnection: func(cs tls.ConnectionState) error {
				if len(cs.PeerCertificates) == 0 || !bytes.Equal(cs.PeerCertificates[0].Raw, leaf.Raw) {
					return bad
				}
				return nil
			},
		},
	}
	return &url.URL{Scheme: "https", Host: address}, transport, nil
}

type Launch struct {
	BootstrapURL string `json:"bootstrapUrl"`
	Grant        string `json:"grant"`
	VNCFallback  bool   `json:"vncFallback"`
}
type ViewerRequest struct {
	Credential string `json:"credential"`
	Host       string `json:"host"`
	Generation string `json:"generation,omitempty"`
}
type Bootstrap struct {
	GatewayCredential string    `json:"gatewayCredential"`
	ViewerToken       string    `json:"viewerToken"`
	ExpiresAt         time.Time `json:"expiresAt"`
}
type ViewerAccess struct {
	Endpoint   Endpoint  `json:"endpoint"`
	Generation string    `json:"generation"`
	ExpiresAt  time.Time `json:"expiresAt"`
}
