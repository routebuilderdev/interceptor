package main

import (
	"reflect"
	"testing"
	"time"
)

func TestCookieCache(t *testing.T) {
	now := time.Date(2026, time.December, 10, 12, 0, 0, 0, time.UTC)
	cache := newCookieCache(30*time.Second, func() time.Time { return now })
	const url = "https://github.com"

	if got, ok := cache.get(url); ok || got != nil {
		t.Fatalf("empty cache get() = (%v, %v), want (nil, false)", got, ok)
	}

	want := []cookie{{Name: "session", Value: "abc123"}}
	cache.set(url, want)
	got, ok := cache.get(url)
	if !ok || !reflect.DeepEqual(got, want) {
		t.Fatalf("cache get() = (%v, %v), want (%v, true)", got, ok, want)
	}

	now = now.Add(30*time.Second + time.Nanosecond)
	if got, ok := cache.get(url); ok || got != nil {
		t.Fatalf("expired cache get() = (%v, %v), want (nil, false)", got, ok)
	}
}
