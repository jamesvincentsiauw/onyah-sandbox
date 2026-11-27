package auth

import (
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestSessionRoundTrip(t *testing.T) {
	s, err := NewSessions(strings.Repeat("k", 64), true)
	if err != nil {
		t.Fatal(err)
	}
	now := time.Now()
	rec := httptest.NewRecorder()
	s.Issue(rec, "user-1", now)
	cookie := rec.Result().Cookies()[0]

	req := httptest.NewRequest(http.MethodGet, "/", nil)
	req.AddCookie(cookie)
	if id, ok := s.UserID(req, now); !ok || id != "user-1" {
		t.Fatalf("valid cookie rejected: %q %v", id, ok)
	}
	if _, ok := s.UserID(req, now.Add(31*24*time.Hour)); ok {
		t.Fatal("expired cookie accepted")
	}

	tampered := *cookie
	tampered.Value = strings.Replace(cookie.Value, "user-1", "user-2", 1)
	req2 := httptest.NewRequest(http.MethodGet, "/", nil)
	req2.AddCookie(&tampered)
	if _, ok := s.UserID(req2, now); ok {
		t.Fatal("tampered cookie accepted")
	}
}
