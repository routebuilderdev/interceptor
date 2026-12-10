//go:build darwin

package main

import (
	"bytes"
	"fmt"
	"os/exec"
)

// securityKey retrieves the Chrome AES-256 master key from macOS Keychain via
// the `security` CLI, querying the "Chrome Safe Storage" generic password.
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
	key := extractQuotedPassword(payload)
	if key == "" {
		return nil, fmt.Errorf("keychain item has no password: %q", payload)
	}
	return []byte(key), nil
}

// extractQuotedPassword pulls the last double-quoted value from security
// output, which is where the -g password is printed.
func extractQuotedPassword(s string) string {
	last := -1
	start := 0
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
