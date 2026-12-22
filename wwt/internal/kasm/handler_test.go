package kasm

import (
	"net/http"

	"github.com/xorhub/waas/wwt/internal/gateway"
	"github.com/xorhub/waas/wwt/internal/jwks"
	"github.com/xorhub/waas/wwt/internal/proxy"
)

// The tests in this package predate the gateway mux and pin the whole
// /p/kasmvnc/ behavior end to end. They drive the annex through the real mux,
// as cmd/main.go wires it, behind the Handler they were written against.

// cookieName is the gateway's session cookie as the browser sees it,
// spelled out: these tests pin the wire contract, not a Go constant.
const cookieName = "waas_annex"

type Handler struct {
	*Annex
	mux *gateway.Mux
}

func NewHandler(issuer string, keys *jwks.Client, api proxy.APIClient) *Handler {
	annex := NewAnnex(api)
	return &Handler{Annex: annex, mux: gateway.NewMux(issuer, keys, api, annex)}
}

func (h *Handler) ServeHTTP(w http.ResponseWriter, r *http.Request) { h.mux.ServeHTTP(w, r) }
