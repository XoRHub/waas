package handler

import (
	"net/http"

	"github.com/go-chi/chi/v5"

	"github.com/xorhub/waas/api-server/internal/service"
	"github.com/xorhub/waas/shared/selkies"
)

// InternalHandler serves the service-to-service API consumed by the
// WebSocket proxy. It is guarded by the internal token middleware and must
// never be exposed through the public ingress.
type InternalHandler struct {
	workspaces *service.WorkspaceService
}

func NewInternalHandler(workspaces *service.WorkspaceService) *InternalHandler {
	return &InternalHandler{workspaces: workspaces}
}

// ConnectionInfo handles GET /internal/v1/sessions/{id}/connection: resolves
// a validated session into guacd connection parameters (host, port,
// protocol, desktop credentials).
func (h *InternalHandler) ConnectionInfo(w http.ResponseWriter, r *http.Request) {
	info, err := h.workspaces.ConnectionInfo(r.Context(), chi.URLParam(r, "id"))
	if err != nil {
		fail(w, r, err)
		return
	}
	ok(w, info)
}

// EndSession handles POST /internal/v1/sessions/{id}/end, called by the
// proxy when the desktop stream closes.
func (h *InternalHandler) EndSession(w http.ResponseWriter, r *http.Request) {
	if err := h.workspaces.EndSession(r.Context(), chi.URLParam(r, "id")); err != nil {
		fail(w, r, err)
		return
	}
	noContent(w)
}

// SelkiesBootstrap exchanges one grant, never a master token.
func (h *InternalHandler) SelkiesBootstrap(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	var in selkies.ViewerRequest
	if err := decode(r, &in); err != nil {
		fail(w, r, err)
		return
	}
	result, err := h.workspaces.ConsumeSelkiesBootstrap(r.Context(), chi.URLParam(r, "id"), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	ok(w, result)
}

// SelkiesAccess resolves one gateway request. Active sockets send the exact
// generation from initial authorization; those checks get only a 204.
func (h *InternalHandler) SelkiesAccess(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 2048)
	var in selkies.ViewerRequest
	if err := decode(r, &in); err != nil {
		fail(w, r, err)
		return
	}
	result, err := h.workspaces.AuthorizeSelkies(r.Context(), chi.URLParam(r, "id"), in)
	if err != nil {
		fail(w, r, err)
		return
	}
	if in.Generation != "" {
		noContent(w)
		return
	}
	ok(w, result)
}
