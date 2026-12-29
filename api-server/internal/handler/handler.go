// Package handler contains the HTTP handlers. Handlers are methods on
// injectable structs, call services only (never repositories), and speak the
// {"data": …} envelope with RFC 7807 errors.
package handler

import (
	"cmp"
	"encoding/json"
	"errors"
	"log/slog"
	"net/http"
	"strconv"
	"strings"

	apierrors "k8s.io/apimachinery/pkg/api/errors"

	"github.com/xorhub/waas/api-server/internal/apierror"
	"github.com/xorhub/waas/api-server/internal/response"
)

const (
	defaultPageSize = 20
	maxPageSize     = 200
)

func pagination(r *http.Request) (page, pageSize int) {
	page, _ = strconv.Atoi(r.URL.Query().Get("page"))
	if page < 1 {
		page = 1
	}
	pageSize, _ = strconv.Atoi(r.URL.Query().Get("page_size"))
	if pageSize < 1 {
		pageSize = defaultPageSize
	}
	if pageSize > maxPageSize {
		pageSize = maxPageSize
	}
	return page, pageSize
}

func decode(r *http.Request, into any) error {
	if err := json.NewDecoder(r.Body).Decode(into); err != nil {
		// The router caps every body (middleware.MaxBody).
		if tooBig := (*http.MaxBytesError)(nil); errors.As(err, &tooBig) {
			return apierror.TooLarge("request body exceeds the size limit")
		}
		// The decoder's reason: a typed field (a Kubernetes quantity, say)
		// refuses a malformed value here, before any service validation.
		return apierror.BadRequest("invalid JSON body: " + err.Error())
	}
	return nil
}

// fail logs unexpected errors once (at the HTTP entry point, per the
// no-double-logging rule) and renders the RFC 7807 response.
func fail(w http.ResponseWriter, r *http.Request, err error) {
	var problem *apierror.Problem
	isProblem := errors.As(err, &problem)
	switch {
	// The cluster's schema refusing what the caller sent: their 400.
	case !isProblem && apierrors.IsInvalid(err):
		slog.WarnContext(r.Context(), "request refused by the cluster", "method", r.Method, "path", r.URL.Path, "error", err)
		err = apierror.BadRequest(invalidDetail(err))
	case !isProblem || problem.Status >= 500:
		slog.ErrorContext(r.Context(), "request failed", "method", r.Method, "path", r.URL.Path, "error", err)
	}
	apierror.Write(w, err)
}

// invalidDetail words an Invalid error from its causes alone: the message
// around them names internal objects.
func invalidDetail(err error) string {
	var status apierrors.APIStatus
	var causes []string
	if errors.As(err, &status) && status.Status().Details != nil {
		for _, c := range status.Status().Details.Causes {
			// "<nil>" is how a rule on the object's root names its path.
			if c.Field != "" && c.Field != "<nil>" {
				c.Message = c.Field + ": " + c.Message
			}
			causes = append(causes, c.Message)
		}
	}
	return cmp.Or(strings.Join(causes, "; "), "the cluster refused the object as invalid")
}

func ok(w http.ResponseWriter, data any) {
	response.JSON(w, http.StatusOK, data)
}

func created(w http.ResponseWriter, data any) {
	response.JSON(w, http.StatusCreated, data)
}

func noContent(w http.ResponseWriter) {
	w.WriteHeader(http.StatusNoContent)
}

func list(w http.ResponseWriter, data any, total, page, pageSize int) {
	response.List(w, http.StatusOK, data, response.Meta{Total: total, Page: page, PageSize: pageSize})
}
