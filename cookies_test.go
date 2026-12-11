package main

import (
	"database/sql"
	"os"
	"path/filepath"
	"runtime"
	"testing"
)

func TestReadCookiesIncludesNativeMessagingFields(t *testing.T) {
	if runtime.GOOS != "linux" {
		t.Skip("test fixture uses the Linux Chrome profile path")
	}
	home := t.TempDir()
	t.Setenv("HOME", home)
	dbPath := filepath.Join(home, ".config", "google-chrome", "Default", "Cookies")
	if err := os.MkdirAll(filepath.Dir(dbPath), 0o700); err != nil {
		t.Fatalf("create profile directory: %v", err)
	}
	db, err := sql.Open("sqlite", dbPath)
	if err != nil {
		t.Fatalf("open fixture: %v", err)
	}
	_, err = db.Exec(`CREATE TABLE cookies (
		host_key TEXT NOT NULL,
		name TEXT NOT NULL,
		value TEXT,
		encrypted_value BLOB,
		path TEXT NOT NULL,
		expires_utc INTEGER NOT NULL,
		is_secure INTEGER NOT NULL,
		is_httponly INTEGER NOT NULL,
		samesite INTEGER NOT NULL,
		top_frame_site_key TEXT NOT NULL,
		has_cross_site_ancestor INTEGER NOT NULL
	)`)
	if err != nil {
		t.Fatalf("create cookie table: %v", err)
	}
	_, err = db.Exec(`INSERT INTO cookies (
		host_key, name, value, encrypted_value, path, expires_utc,
		is_secure, is_httponly, samesite, top_frame_site_key, has_cross_site_ancestor
	) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		".github.com", "session", "abc123", []byte{}, "/", 123,
		1, 1, 1, "https://example.com", 1,
	)
	if err != nil {
		t.Fatalf("insert cookie: %v", err)
	}
	if err := db.Close(); err != nil {
		t.Fatalf("close fixture: %v", err)
	}

	got, err := readCookies("https://github.com")
	if err != nil {
		t.Fatalf("readCookies() error = %v", err)
	}
	if len(got) != 1 {
		t.Fatalf("readCookies() returned %d cookies, want 1", len(got))
	}
	c := got[0]
	if c.Domain != ".github.com" || c.Path != "/" {
		t.Errorf("domain/path = %q/%q, want .github.com and /", c.Domain, c.Path)
	}
	if c.PartitionKey == nil || c.PartitionKey.TopLevelSite != "https://example.com" || !c.PartitionKey.HasCrossSiteAncestor {
		t.Errorf("partitionKey = %+v, want example.com with cross-site ancestor", c.PartitionKey)
	}
	if c.Value != "abc123" || c.Expires != 123 || !c.Secure || !c.HttpOnly || c.SameSite != "lax" {
		t.Errorf("existing cookie fields changed: %+v", c)
	}
}
