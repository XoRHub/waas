package selkies

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"io"
	"net/http"
	"net/url"
	"regexp"
	"time"

	"github.com/xorhub/waas/shared/selkies"
)

var generationName = regexp.MustCompile(`^[a-f0-9]{64}$`)

type API struct {
	base   string
	token  string
	client *http.Client
}

var errViewerAPI = errors.New("the Selkies internal authority denied access or was unavailable")

// These errors carry only a bounded internal classification, never remote
// messages, credentials, or identifiers. The viewer response stays generic.
type authorityFailure string

func (e authorityFailure) Error() string { return errViewerAPI.Error() }

const (
	failureCookie    authorityFailure = "cookie_missing_or_ambiguous"
	failureInput     authorityFailure = "invalid_credential"
	failureDenied    authorityFailure = "authority_denied"
	failureTransport authorityFailure = "authority_transport"
	failureTimeout   authorityFailure = "authority_deadline"
	failureStatus    authorityFailure = "authority_unexpected_status"
	failureResponse  authorityFailure = "authority_invalid_response"
	failureEndpoint  authorityFailure = "endpoint_invalid"
)

func authorityOutcome(prefix string, err error) string {
	var failure authorityFailure
	if !errors.As(err, &failure) {
		return prefix + "other"
	}
	return prefix + string(failure)
}

func NewAPI(base, token string) (*API, error) {
	u, err := url.Parse(base)
	if err != nil || token == "" || (u.Scheme != "http" && u.Scheme != "https") || u.Host == "" || u.User != nil || u.Path != "" || u.RawQuery != "" || u.ForceQuery || u.Fragment != "" {
		return nil, errViewerAPI
	}
	transport := http.DefaultTransport.(*http.Transport).Clone()
	transport.Proxy = nil
	return &API{base: base, token: token, client: &http.Client{Transport: transport, Timeout: 4 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error { return http.ErrUseLastResponse }}}, nil
}

func (a *API) post(ctx context.Context, sid, action string, in selkies.ViewerRequest, out any) error {
	if !selkies.ValidSessionID(sid) || !selkies.ValidCredential(in.Credential) {
		return failureInput
	}
	data, err := json.Marshal(in)
	if err != nil {
		return errViewerAPI
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, a.base+"/internal/v1/selkies/"+sid+"/"+action, bytes.NewReader(data))
	if err != nil {
		return errViewerAPI
	}
	req.Header.Set("X-Internal-Token", a.token)
	req.Header.Set("Content-Type", "application/json")
	r, err := a.client.Do(req)
	if err != nil {
		if errors.Is(err, context.DeadlineExceeded) {
			return failureTimeout
		}
		return failureTransport
	}
	defer r.Body.Close()
	if out == nil && r.StatusCode == http.StatusNoContent {
		return nil
	}
	if out == nil || r.StatusCode != http.StatusOK {
		switch r.StatusCode {
		case http.StatusUnauthorized, http.StatusForbidden:
			return failureDenied
		default:
			return failureStatus
		}
	}
	if json.NewDecoder(io.LimitReader(r.Body, 32768)).Decode(out) != nil {
		return failureResponse
	}
	return nil
}

func (a *API) Consume(ctx context.Context, sid, host, credential string) (ViewerBootstrap, error) {
	var envelope struct {
		Data selkies.Bootstrap `json:"data"`
	}
	if err := a.post(ctx, sid, "bootstrap", selkies.ViewerRequest{Host: host, Credential: credential}, &envelope); err != nil {
		return ViewerBootstrap{}, err
	}
	return ViewerBootstrap(envelope.Data), nil
}

func (a *API) Authorize(r *http.Request, sid string) (Grant, error) {
	cookie, err := r.Cookie(GatewayCookie)
	if err != nil || len(r.CookiesNamed(GatewayCookie)) != 1 {
		return Grant{}, failureCookie
	}
	var envelope struct {
		Data selkies.ViewerAccess `json:"data"`
	}
	if err := a.post(r.Context(), sid, "access", selkies.ViewerRequest{Host: r.Host, Credential: cookie.Value}, &envelope); err != nil {
		return Grant{}, err
	}
	access := envelope.Data
	origin, transport, err := access.Endpoint.PinnedTransport()
	if err != nil || !generationName.MatchString(access.Generation) {
		return Grant{}, failureEndpoint
	}
	return Grant{PodUID: access.Generation, Origin: origin, Transport: transport, ExpiresAt: access.ExpiresAt}, nil
}

func (a *API) Current(ctx context.Context, sid, generation string, r *http.Request) (bool, error) {
	cookie, err := r.Cookie(GatewayCookie)
	if err != nil || len(r.CookiesNamed(GatewayCookie)) != 1 {
		return false, failureCookie
	}
	if !generationName.MatchString(generation) {
		return false, failureInput
	}
	err = a.post(ctx, sid, "access", selkies.ViewerRequest{Host: r.Host, Credential: cookie.Value, Generation: generation}, nil)
	return err == nil, err
}
