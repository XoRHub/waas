package service

import (
	"context"
	"io"
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestHTTPWoLRelay(t *testing.T) {
	if NewHTTPWoLRelay("", "token") != nil {
		t.Fatal("no URL must mean no relay")
	}
	for _, tc := range []struct {
		name, token, auth string
		status            int
		wantErr           bool
	}{
		{name: "with token", token: "s3cret", auth: "Bearer s3cret", status: http.StatusOK},
		{name: "without token", status: http.StatusNoContent},
		{name: "relay refuses", status: http.StatusBadGateway, wantErr: true},
	} {
		t.Run(tc.name, func(t *testing.T) {
			srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
				body, _ := io.ReadAll(r.Body)
				if r.Method != http.MethodPost || string(body) != `{"mac":"aa:bb:cc:dd:ee:ff"}` {
					t.Errorf("request = %s %s", r.Method, body)
				}
				if got := r.Header.Get("Authorization"); got != tc.auth {
					t.Errorf("Authorization = %q, want %q", got, tc.auth)
				}
				w.WriteHeader(tc.status)
			}))
			defer srv.Close()
			err := NewHTTPWoLRelay(srv.URL, tc.token).Wake(context.Background(), "aa:bb:cc:dd:ee:ff")
			if (err != nil) != tc.wantErr {
				t.Fatalf("Wake error = %v, wantErr %v", err, tc.wantErr)
			}
		})
	}
}
