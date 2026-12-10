package main

import (
	"crypto/aes"
	"crypto/cipher"
	"errors"
	"fmt"
)

const (
	cookieCipherVersionPrefix = "v"
	cookieNonceSize           = 12
	gcmTagSize                = 16
	v20HostHashSize           = 32
)

// errKeyUnavailable is returned when the OS keyring cannot provide the
// decryption key. Callers fall back to exposing the ciphertext as-is.
var errKeyUnavailable = errors.New("os keyring unavailable")

// Decrypt decrypts a Chrome cookie encrypted_value in the v10/v20 AES-256-GCM
// wire format:
//
//	[0:3]   version tag ("v10" / "v20")
//	[3:15]  12-byte AES-GCM nonce
//	[15:n-16] ciphertext
//	[n-16:n]  16-byte GCM authentication tag
//
// v20 plaintext is prefixed with a 32-byte SHA-256 host hash, which is
// stripped to recover the cookie value. v10 plaintext is the value as-is.
//
// When a key is provided it is used directly; otherwise the per-OS keyring is
// consulted via osCryptKey. Returns errKeyUnavailable when the keyring cannot
// be reached and no key was provided.
func Decrypt(encrypted []byte, key ...[]byte) ([]byte, error) {
	if len(encrypted) < 3+cookieNonceSize+gcmTagSize {
		return nil, fmt.Errorf("encrypted value too short: %d bytes", len(encrypted))
	}

	prefix := string(encrypted[:3])
	switch prefix {
	case "v10", "v20":
	default:
		return nil, fmt.Errorf("unsupported encrypted value prefix %q", prefix)
	}

	if len(key) == 0 {
		k, err := osCryptKey()
		if err != nil {
			return nil, err
		}
		key = [][]byte{k}
	}

	block, err := aes.NewCipher(key[0])
	if err != nil {
		return nil, fmt.Errorf("aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("gcm: %w", err)
	}

	nonce := encrypted[3 : 3+cookieNonceSize]
	// ciphertext is followed by the 16-byte GCM tag; gcm.Open expects them
	// concatenated (ciphertext||tag), so pass the whole tail.
	sealed := encrypted[3+cookieNonceSize:]

	plaintext, err := gcm.Open(nil, nonce, sealed, nil)
	if err != nil {
		return nil, fmt.Errorf("gcm decrypt: %w", err)
	}

	if prefix == "v20" {
		if len(plaintext) <= v20HostHashSize {
			return nil, fmt.Errorf("v20 plaintext too short for host hash: %d bytes", len(plaintext))
		}
		plaintext = plaintext[v20HostHashSize:]
	}

	return plaintext, nil
}
