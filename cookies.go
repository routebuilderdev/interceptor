package main

import (
	"database/sql"
	"encoding/base64"
	"fmt"
	"io"
	"net/url"
	"os"
	"path/filepath"
	"runtime"

	_ "modernc.org/sqlite"
)

// cookie is the JSON shape returned by --cookies.
type cookie struct {
	Name     string `json:"name"`
	Value    string `json:"value"`
	HttpOnly bool   `json:"httpOnly"`
	Secure   bool   `json:"secure"`
	SameSite string `json:"sameSite"`
	Expires  int64  `json:"expires"`
}

// chromeCookiePath returns the Default profile Cookies SQLite for this OS.
func chromeCookiePath() (string, error) {
	home := os.Getenv("HOME")
	switch runtime.GOOS {
	case "linux":
		return filepath.Join(home, ".config", "google-chrome", "Default", "Cookies"), nil
	case "darwin":
		return filepath.Join(home, "Library", "Application Support", "Google", "Chrome", "Default", "Cookies"), nil
	case "windows":
		return filepath.Join(os.Getenv("LOCALAPPDATA"), "Google", "Chrome", "User Data", "Default", "Cookies"), nil
	default:
		return "", fmt.Errorf("unsupported OS %q for cookie database lookup", runtime.GOOS)
	}
}

// copyToTemp copies src to a temporary file and returns its path.
// The caller must delete the returned file after reading it.
func copyToTemp(src string) (string, error) {
	in, err := os.Open(src)
	if err != nil {
		return "", fmt.Errorf("open cookie database: %w", err)
	}
	defer in.Close()

	out, err := os.CreateTemp("", "interceptor-cookies-*.db")
	if err != nil {
		return "", fmt.Errorf("create temp cookie database: %w", err)
	}
	defer out.Close()

	if _, err := io.Copy(out, in); err != nil {
		os.Remove(out.Name())
		return "", fmt.Errorf("copy cookie database: %w", err)
	}
	return out.Name(), nil
}

// readCookies reads Chrome cookies matching the host of rawURL from the Default
// profile. The cookie database is copied to a temp file, opened read-only,
// then deleted.
func readCookies(rawURL string) ([]cookie, error) {
	u, err := url.Parse(rawURL)
	if err != nil {
		return nil, fmt.Errorf("parse cookie url %q: %w", rawURL, err)
	}
	domain := u.Host
	if domain == "" {
		domain = rawURL
	}

	dbPath, err := chromeCookiePath()
	if err != nil {
		return nil, err
	}
	if _, err := os.Stat(dbPath); os.IsNotExist(err) {
		// No Chrome profile on this machine; no cookies to report.
		return []cookie{}, nil
	}
	tmpPath, err := copyToTemp(dbPath)
	if err != nil {
		return nil, err
	}
	defer os.Remove(tmpPath)

	db, err := sql.Open("sqlite", tmpPath+"?mode=ro&_busy_timeout=5000")
	if err != nil {
		return nil, fmt.Errorf("open cookie database: %w", err)
	}
	defer db.Close()

	rows, err := db.Query(`
		SELECT name, value, encrypted_value, is_secure, is_httponly, expires_utc, samesite
		FROM cookies
		WHERE host_key = ? OR host_key = '.' || ?
		ORDER BY name
	`, domain, domain)
	if err != nil {
		return nil, fmt.Errorf("query cookies: %w", err)
	}
	defer rows.Close()

	cookies := []cookie{}
	for rows.Next() {
		var c cookie
		var value sql.NullString
		var encrypted []byte
		var isSecure, isHttpOnly int
		var expires, sameSite int64
		if err := rows.Scan(&c.Name, &value, &encrypted, &isSecure, &isHttpOnly, &expires, &sameSite); err != nil {
			return nil, fmt.Errorf("scan cookie row: %w", err)
		}

		if len(encrypted) > 0 {
			// Encrypted; decrypt via the OS keyring (T2). Fall back to exposing
			// the ciphertext as base64 when the keyring is unavailable so a
			// missing keyring never breaks cookie reads.
			if decrypted, err := Decrypt(encrypted); err == nil {
				c.Value = string(decrypted)
			} else {
				c.Value = base64.StdEncoding.EncodeToString(encrypted)
			}
		} else if value.Valid {
			c.Value = value.String
		}
		c.Secure = isSecure != 0
		c.HttpOnly = isHttpOnly != 0
		c.SameSite = sameSiteName(sameSite)
		c.Expires = expires // microseconds since Windows epoch (1601)
		cookies = append(cookies, c)
	}

	return cookies, nil
}

// sameSiteName maps Chrome's samesite column to its string form.
// -1 = unspecified, 0 = no_restriction, 1 = lax, 2 = strict.
func sameSiteName(v int64) string {
	switch v {
	case -1:
		return "unspecified"
	case 0:
		return "no_restriction"
	case 1:
		return "lax"
	case 2:
		return "strict"
	default:
		return "unspecified"
	}
}
