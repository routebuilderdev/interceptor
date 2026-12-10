//go:build windows

package main

import (
	"encoding/base64"
	"encoding/json"
	"os"
	"path/filepath"
	"unsafe"

	"golang.org/x/sys/windows"
)

// localState is a minimal slice of Chrome's Local State JSON.
type localState struct {
	OsCrypt struct {
		EncryptedKey string `json:"encrypted_key"`
	} `json:"os_crypt"`
}

// osCryptKey retrieves the Chrome AES-256 master key by DPAPI-unprotecting the
// os_crypt.encrypted_key from Chrome's Local State file.
func osCryptKey() ([]byte, error) {
	localStatePath := filepath.Join(os.Getenv("LOCALAPPDATA"), "Google", "Chrome", "User Data", "Local State")
	data, err := os.ReadFile(localStatePath)
	if err != nil {
		return nil, errKeyUnavailable
	}

	var ls localState
	if err := json.Unmarshal(data, &ls); err != nil {
		return nil, errKeyUnavailable
	}
	if ls.OsCrypt.EncryptedKey == "" {
		return nil, errKeyUnavailable
	}

	blob, err := base64.StdEncoding.DecodeString(ls.OsCrypt.EncryptedKey)
	if err != nil {
		return nil, errKeyUnavailable
	}

	var in, out windows.DataBlob
	in.Size = uint32(len(blob))
	if len(blob) > 0 {
		in.Data = &blob[0]
	}

	// CryptUnprotectData returns err via the syscall; on success out.Data holds
	// the decrypted key.
	if err := windows.CryptUnprotectData(&in, nil, nil, 0, nil, 0, &out); err != nil {
		return nil, errKeyUnavailable
	}
	defer windows.LocalFree(windows.Handle(unsafe.Pointer(out.Data)))

	key := unsafe.Slice(out.Data, int(out.Size))
	key = append([]byte(nil), key...)

	// Older Chromium DPAPI blobs prefix the key with "DPAPI".
	if len(key) > 5 && string(key[:5]) == "DPAPI" {
		key = key[5:]
	}
	if len(key) == 0 {
		return nil, errKeyUnavailable
	}
	return key, nil
}
