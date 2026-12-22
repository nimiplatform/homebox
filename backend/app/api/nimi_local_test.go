package main

import (
	"net/http"
	"net/http/httptest"
	"testing"
)

func TestNimiHostKeyMiddleware(t *testing.T) {
	const expectedKey = "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef"

	called := false
	handler := nimiHostKeyMiddleware(expectedKey)(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		called = true
		w.WriteHeader(http.StatusOK)
		_, _ = w.Write([]byte(`{"ok":true}`))
	}))

	t.Run("rejects missing host key with 403", func(t *testing.T) {
		called = false
		req := httptest.NewRequest(http.MethodPost, "/api/v1/nimi/local-session", nil)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %d", rec.Code)
		}
		if called {
			t.Fatalf("expected downstream handler not to be invoked")
		}
	})

	t.Run("rejects wrong host key with 403", func(t *testing.T) {
		called = false
		req := httptest.NewRequest(http.MethodPost, "/api/v1/nimi/local-session", nil)
		req.Header.Set(nimiHostKeyHeader, "wrong-key")
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusForbidden {
			t.Fatalf("expected 403 Forbidden, got %d", rec.Code)
		}
		if called {
			t.Fatalf("expected downstream handler not to be invoked")
		}
	})

	t.Run("allows exact matching host key", func(t *testing.T) {
		called = false
		req := httptest.NewRequest(http.MethodPost, "/api/v1/nimi/local-session", nil)
		req.Header.Set(nimiHostKeyHeader, expectedKey)
		rec := httptest.NewRecorder()
		handler.ServeHTTP(rec, req)

		if rec.Code != http.StatusOK {
			t.Fatalf("expected 200 OK, got %d", rec.Code)
		}
		if !called {
			t.Fatalf("expected downstream handler to be invoked")
		}
	})
}
