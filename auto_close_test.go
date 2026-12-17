package main

import (
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"strings"
	"testing"
	"time"
)

func TestAutoCloseDefaultsAndPersistence(t *testing.T) {
	now := time.Now()
	path := filepath.Join(t.TempDir(), "local", "auto-close.json")
	timer := loadAutoClose(path, now)
	if options := timer.current(); !options.Enabled || options.Minutes != 30 {
		t.Fatalf("unexpected defaults: %+v", options)
	}
	if timer.expired(now.Add(30*time.Minute-time.Second)) || !timer.expired(now.Add(30*time.Minute)) {
		t.Fatal("default timer expires at the wrong time")
	}

	disabled := autoCloseOptions{Minutes: 45}
	if err := timer.save(disabled); err != nil {
		t.Fatal(err)
	}
	restarted := loadAutoClose(path, now)
	if restarted.current() != disabled || restarted.expired(now.Add(24*time.Hour)) {
		t.Fatal("disabled timer was not restored after restart")
	}
	if err := restarted.save(autoCloseOptions{Enabled: true}); err == nil {
		t.Fatal("accepted a zero-minute delay")
	}
	if options := restarted.current(); options != disabled {
		t.Fatalf("invalid update changed settings to %+v", options)
	}
}

func TestAutoCloseResetsOnlyForAuthorizedActivity(t *testing.T) {
	now := time.Now()
	timer := loadAutoClose(filepath.Join(t.TempDir(), "auto-close.json"), now.Add(-time.Hour))
	handler := webHandler(store{dir: filepath.Join(t.TempDir(), "data")}, "127.0.0.1:8080", "key", "", timer)
	request := func(method, path, auth, body string) *httptest.ResponseRecorder {
		r := httptest.NewRequest(method, "http://127.0.0.1:8080"+path, strings.NewReader(body))
		r.Header.Set("Authorization", auth)
		w := httptest.NewRecorder()
		handler.ServeHTTP(w, r)
		return w
	}
	if response := request(http.MethodGet, "/api/registry", "Bearer key", ""); response.Code != 200 {
		t.Fatal(response.Code, response.Body.String())
	}
	if response := request(http.MethodPost, "/api/activity", "", ""); response.Code != 403 {
		t.Fatal(response.Code, response.Body.String())
	}
	if !timer.expired(now) {
		t.Fatal("polling or unauthorized requests reset the idle timer")
	}
	if response := request(http.MethodPost, "/api/activity", "Bearer key", ""); response.Code != 204 {
		t.Fatal(response.Code, response.Body.String())
	}
	if timer.expired(now) {
		t.Fatal("activity did not reset the idle timer")
	}
	if response := request(http.MethodPost, "/api/auto-close", "Bearer key", `{"enabled":true,"minutes":2}`); response.Code != 200 {
		t.Fatal(response.Code, response.Body.String())
	}
	if timer.expired(now.Add(time.Minute)) || !timer.expired(now.Add(3*time.Minute)) {
		t.Fatal("updated timer does not use the requested delay")
	}
}
