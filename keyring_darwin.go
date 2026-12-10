//go:build darwin

package main

import (
	"bytes"
	"fmt"
	"os/exec"
)

// darwinKey retrieves the Chrome AES-128 master key from macOS Keychain via
// the `security` CLI, querying the "Chrome Safe Storage" generic password.
// The returned password bytes are passed through PBKDF2-HMAC-SHA1 (1003
// iterations) by deriveKey to produce the AES-128 key.
//
// Any failure (security CLI missing, item not found, ...) degrades to
// errKeyUnavailable so callers fall back gracefully.
func osCryptKey() ([]byte, error) {
	cmd := exec.Command("security", "find-generic-password", "-s", "Chrome Safe Storage", "-g")
	var stderr bytes.Buffer
	cmd.Stderr = &stderr
	out, err := cmd.Output()
	if err != nil {
		return nil, errKeyUnavailable
	}

	// The password is printed on stderr (with -g), wrapped in quotes.
	// Prefer stderr, fall back to stdout.
	payload := stderr.String()
	if payload == "" {
		payload = string(out)
	}
	pass := extractQuotedPassword(payload)
	if pass == "" {
		return nil, fmt.Errorf("keychain item has no password: %q", payload)
	}
	return []byte(pass), nil
}

// extractQuotedPassword pulls the last double-quoted value from security
// output, which is where the -g password is printed.
func extractQuotedPassword(s string) string {
	start := -1
	last := -1
	for i := 0; i < len(s); i++ {
		if s[i] == '"' {
			if start < 0 {
				start = i + 1
			} else {
				last = i
				start = -1
			}
		}
	}
	if last < 0 || start < 0 {
		return ""
	}
	return s[start:last]
}
