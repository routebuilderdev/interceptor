package main

import (
	"bytes"
	"encoding/json"
	"sync/atomic"
	"testing"
	"time"
)

func TestNativeServerCachesCookieReads(t *testing.T) {
	var reads atomic.Int32
	server := newNativeServer(func(string) ([]cookie, error) {
		reads.Add(1)
		time.Sleep(100 * time.Millisecond)
		return []cookie{{Name: "session", Value: "abc123"}}, nil
	})
	input := frameForTest([]byte(`{"type":"get_cookies","url":"https://github.com","request_id":"req-1"}`))

	serveOnce := func() time.Duration {
		t.Helper()
		var output bytes.Buffer
		start := time.Now()
		if err := server.serve(bytes.NewReader(input), &output); err != nil {
			t.Fatalf("serve() error = %v", err)
		}
		var got response
		if err := readMessage(&output, &got); err != nil {
			t.Fatalf("read response: %v", err)
		}
		return time.Since(start)
	}

	if elapsed := serveOnce(); elapsed >= 200*time.Millisecond {
		t.Errorf("first request took %v, want <200ms", elapsed)
	}
	if elapsed := serveOnce(); elapsed >= 50*time.Millisecond {
		t.Errorf("cached request took %v, want <50ms", elapsed)
	}
	if got := reads.Load(); got != 1 {
		t.Errorf("cookie reader calls = %d, want 1 after a cache hit", got)
	}
}

func TestNativeServerHandlesRequestsConcurrently(t *testing.T) {
	fastRead := make(chan struct{})
	server := newNativeServer(func(url string) ([]cookie, error) {
		if url == "https://slow.example" {
			select {
			case <-fastRead:
			case <-time.After(250 * time.Millisecond):
			}
		} else {
			close(fastRead)
		}
		return []cookie{{Name: url}}, nil
	})
	input := append(
		frameForTest([]byte(`{"type":"get_cookies","url":"https://slow.example","request_id":"req-slow"}`)),
		frameForTest([]byte(`{"type":"get_cookies","url":"https://fast.example","request_id":"req-fast"}`))...,
	)
	var output bytes.Buffer

	start := time.Now()
	if err := server.serve(bytes.NewReader(input), &output); err != nil {
		t.Fatalf("serve() error = %v", err)
	}
	if elapsed := time.Since(start); elapsed >= 200*time.Millisecond {
		t.Errorf("concurrent requests took %v, want <200ms", elapsed)
	}

	for _, wantID := range []string{"req-fast", "req-slow"} {
		var got response
		if err := readMessage(&output, &got); err != nil {
			t.Fatalf("read %s response: %v", wantID, err)
		}
		if got.RequestID != wantID || got.Type != "cookies" {
			t.Errorf("response = %+v, want cookies/%s", got, wantID)
		}
	}
	if output.Len() != 0 {
		t.Errorf("unexpected trailing output: %d bytes", output.Len())
	}
}

func TestNativeServerEncodesEmptyCookiesAsArray(t *testing.T) {
	server := newNativeServer(func(string) ([]cookie, error) { return nil, nil })
	input := frameForTest([]byte(`{"type":"get_cookies","url":"https://empty.example","request_id":"req-empty"}`))
	var output bytes.Buffer

	if err := server.serve(bytes.NewReader(input), &output); err != nil {
		t.Fatalf("serve() error = %v", err)
	}
	var got struct {
		Cookies json.RawMessage `json:"cookies"`
	}
	if err := readMessage(&output, &got); err != nil {
		t.Fatalf("read response: %v", err)
	}
	if string(got.Cookies) != "[]" {
		t.Errorf("cookies = %s, want []", got.Cookies)
	}
}

func TestNativeServerRejectsInvalidRequests(t *testing.T) {
	var reads atomic.Int32
	server := newNativeServer(func(string) ([]cookie, error) {
		reads.Add(1)
		return []cookie{{Name: "unexpected"}}, nil
	})

	for _, tt := range []struct {
		name    string
		payload string
	}{
		{name: "unknown type", payload: `{"type":"unknown","url":"https://github.com","request_id":"req-unknown"}`},
		{name: "empty URL", payload: `{"type":"get_cookies","url":"","request_id":"req-empty"}`},
	} {
		t.Run(tt.name, func(t *testing.T) {
			input := frameForTest([]byte(tt.payload))
			var output bytes.Buffer
			if err := server.serve(bytes.NewReader(input), &output); err != nil {
				t.Fatalf("serve() error = %v", err)
			}
			var got response
			if err := readMessage(&output, &got); err != nil {
				t.Fatalf("read response: %v", err)
			}
			if got.Type != "error" || got.RequestID == "" || got.Error == "" {
				t.Errorf("response = %+v, want correlated error", got)
			}
		})
	}
	if got := reads.Load(); got != 0 {
		t.Errorf("cookie reader calls = %d, want 0 for invalid requests", got)
	}
}

func TestNativeServerReturnsCookies(t *testing.T) {
	const url = "https://github.com"
	reader := func(gotURL string) ([]cookie, error) {
		if gotURL != url {
			t.Errorf("reader URL = %q, want %q", gotURL, url)
		}
		return []cookie{{
			Name: "session", Value: "abc123", HttpOnly: true,
			Secure: true, SameSite: "lax", Expires: 123,
		}}, nil
	}
	server := newNativeServer(reader)
	input := frameForTest([]byte(`{"type":"get_cookies","url":"https://github.com","request_id":"req-1"}`))
	var output bytes.Buffer

	if err := server.serve(bytes.NewReader(input), &output); err != nil {
		t.Fatalf("serve() error = %v", err)
	}

	var got struct {
		Type      string   `json:"type"`
		RequestID string   `json:"request_id"`
		Cookies   []cookie `json:"cookies"`
		Error     string   `json:"error"`
	}
	if err := readMessage(&output, &got); err != nil {
		t.Fatalf("read response: %v", err)
	}
	if got.Type != "cookies" || got.RequestID != "req-1" || got.Error != "" {
		t.Errorf("response envelope = %+v, want cookies/req-1 without error", got)
	}
	if len(got.Cookies) != 1 || got.Cookies[0].Name != "session" || got.Cookies[0].Value != "abc123" || !got.Cookies[0].HttpOnly {
		t.Errorf("response cookies = %+v, want the reader's cookie", got.Cookies)
	}
	if output.Len() != 0 {
		t.Errorf("unexpected trailing output: %d bytes", output.Len())
	}
}
