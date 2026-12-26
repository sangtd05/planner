package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestOptionsSkipsAuthentication(t *testing.T) {
	auth := &Authenticator{TrustedHeader: "X-Remote-User"}
	next := http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.WriteHeader(http.StatusNoContent)
	})
	h := auth.middleware(next)

	req := httptest.NewRequest(http.MethodOptions, "/caldav/", nil)
	rec := httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusNoContent {
		t.Fatalf("OPTIONS status = %d, want 204", rec.Code)
	}

	req = httptest.NewRequest("PROPFIND", "/caldav/", nil)
	rec = httptest.NewRecorder()
	h.ServeHTTP(rec, req)
	if rec.Code != http.StatusUnauthorized {
		t.Fatalf("unauthenticated PROPFIND status = %d, want 401", rec.Code)
	}
}
