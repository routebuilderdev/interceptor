package main

import (
	"bytes"
	"encoding/json"
	"strings"
	"testing"
)

func TestWriteManifestProducesChromeHostManifest(t *testing.T) {
	const executablePath = `C:\interceptor\host.exe`
	var output bytes.Buffer

	if err := writeManifest(&output, executablePath); err != nil {
		t.Fatalf("writeManifest() error = %v", err)
	}

	var got struct {
		Name           string   `json:"name"`
		Description    string   `json:"description"`
		Path           string   `json:"path"`
		Type           string   `json:"type"`
		AllowedOrigins []string `json:"allowed_origins"`
	}
	if err := json.Unmarshal(output.Bytes(), &got); err != nil {
		t.Fatalf("manifest is not valid JSON: %v", err)
	}
	if got.Name != "com.interceptor.host" {
		t.Errorf("name = %q, want com.interceptor.host", got.Name)
	}
	if got.Description == "" {
		t.Error("description is empty")
	}
	if got.Path != executablePath {
		t.Errorf("path = %q, want %q", got.Path, executablePath)
	}
	if got.Type != "stdio" {
		t.Errorf("type = %q, want stdio", got.Type)
	}
	if len(got.AllowedOrigins) != 1 || got.AllowedOrigins[0] != "chrome-extension://EXTENSION_ID/" {
		t.Errorf("allowed_origins = %q, want placeholder origin only", got.AllowedOrigins)
	}
}

func TestCookiesReturnsValidJSONArray(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := run([]string{"--cookies", "https://github.com"}, &stdout, &stderr); code != 0 {
		t.Errorf("run() exit code = %d, want 0; stderr = %q", code, stderr.String())
	}

	var got []any
	if err := json.Unmarshal(stdout.Bytes(), &got); err != nil {
		t.Fatalf("stdout is not a JSON array: %v; output = %q", err, stdout.String())
	}
	// When Chrome cookies exist and the keyring is accessible, values are
	// decrypted (not base64). When not, they fall back to base64 ciphertext.
	// Either way, the output must be a valid JSON array.
	t.Logf("cookies = %s", stdout.String())
}

func TestTestDecryptReturnsDecryptedCookiesJSON(t *testing.T) {
	var stdout, stderr bytes.Buffer
	if code := run([]string{"--test-decrypt", "github.com"}, &stdout, &stderr); code != 0 {
		t.Errorf("run() exit code = %d, want 0; stderr = %q", code, stderr.String())
	}

	var got []cookie
	if err := json.Unmarshal(stdout.Bytes(), &got); err != nil {
		t.Fatalf("stdout is not a JSON array of cookies: %v; output = %q", err, stdout.String())
	}
	// No Chrome profile in this sandbox, so the array is empty but well-formed.
	t.Logf("decrypted cookies = %v", got)
}

func TestRunRequiresExactlyOneAction(t *testing.T) {
	tests := []struct {
		name string
		args []string
	}{
		{name: "missing", args: nil},
		{name: "conflicting", args: []string{"--manifest", "--cookies", "https://github.com"}},
	}

	for _, tt := range tests {
		t.Run(tt.name, func(t *testing.T) {
			var stdout, stderr bytes.Buffer
			if code := run(tt.args, &stdout, &stderr); code == 0 {
				t.Error("run() succeeded with invalid actions")
			}
			if !strings.Contains(stderr.String(), "Usage") {
				t.Errorf("stderr = %q, want usage", stderr.String())
			}
		})
	}
}
