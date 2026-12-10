package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/hmac"
	"crypto/sha1"
	"errors"
	"fmt"
	"runtime"
)

const (
	gcmTagSize       = 16
	cbcIVSize        = 16
	cbcKeySize       = 16
	v20HostHashSize  = 32
	plaintextHashLen = 16 // bytes of host hash prepended to plaintext on Linux/macOS v10/v11
	pbkdf2Salt       = "saltysalt"
	pbkdf2IterLinux  = 1
	pbkdf2IterMacOS  = 1003
)

// errKeyUnavailable is returned when the OS keyring cannot provide the
// decryption key. Callers fall back to exposing the ciphertext as-is.
var errKeyUnavailable = errors.New("os keyring unavailable")

// pbkdf2 derives a key using PBKDF2-HMAC-SHA1, matching Chromium's os_crypt
// implementation on Linux and macOS.
func pbkdf2(password, salt []byte, iterations, keyLen int) []byte {
	mac := hmac.New(sha1.New, password)
	hashLen := mac.Size()
	numBlocks := (keyLen + hashLen - 1) / hashLen

	var buf [4]byte
	dk := make([]byte, 0, numBlocks*hashLen)
	u := make([]byte, hashLen)

	for block := 1; block <= numBlocks; block++ {
		buf[0] = byte(block >> 24)
		buf[1] = byte(block >> 16)
		buf[2] = byte(block >> 8)
		buf[3] = byte(block)

		mac.Reset()
		mac.Write(salt)
		mac.Write(buf[:])
		copy(u, mac.Sum(nil))

		t := make([]byte, hashLen)
		copy(t, u)
		for c := 2; c <= iterations; c++ {
			mac.Reset()
			mac.Write(u)
			u = u[:0]
			u = mac.Sum(u)
			for i := range t {
				t[i] ^= u[i]
			}
		}
		dk = append(dk, t...)
	}

	return dk[:keyLen]
}

// deriveKey derives the per-OS AES key from the raw keyring secret.
// On Windows the secret is used directly (AES-256). On Linux/macOS the
// secret is run through PBKDF2-HMAC-SHA1 to derive a 16-byte AES-128 key.
// If optKey is provided it is used directly, bypassing osCryptKey and
// derivation (useful for testing).
func deriveKey(secret []byte, optKey ...[]byte) []byte {
	if len(optKey) > 0 {
		return optKey[0]
	}
	switch runtime.GOOS {
	case "linux":
		return pbkdf2(secret, []byte(pbkdf2Salt), pbkdf2IterLinux, cbcKeySize)
	case "darwin":
		return pbkdf2(secret, []byte(pbkdf2Salt), pbkdf2IterMacOS, cbcKeySize)
	default:
		return secret
	}
}

// Decrypt decrypts a Chrome cookie encrypted_value. The wire format depends on
// the OS:
//
// Windows (AES-256-GCM):
//	[0:3]   version tag ("v10" / "v20")
//	[3:15]  12-byte AES-GCM nonce
//	[15:n-16] ciphertext
//	[n-16:n]  16-byte GCM tag
//
// Linux/macOS (AES-128-CBC):
//	[0:3]   version tag ("v10" / "v11")
//	[3:19]  16-byte metadata (skipped)
//	[19:n]  AES-128-CBC ciphertext (IV = 16 space bytes)
//	Plaintext is prefixed with a 16-byte host hash which is stripped.
//
// If optKey is provided it is used directly as the decryption key (Windows)
// or PBKDF2 password input (Linux/macOS), bypassing the OS keyring.
// Returns errKeyUnavailable when the keyring cannot be reached and no key
// was provided.
func Decrypt(encrypted []byte, optKey ...[]byte) ([]byte, error) {
	if len(encrypted) < 3 {
		return nil, fmt.Errorf("encrypted value too short: %d bytes", len(encrypted))
	}

	prefix := string(encrypted[:3])

	switch runtime.GOOS {
	case "windows":
		return decryptGCM(encrypted, prefix, optKey...)
	case "linux", "darwin":
		return decryptCBC(encrypted, prefix, optKey...)
	default:
		return nil, errKeyUnavailable
	}
}

func decryptGCM(encrypted []byte, prefix string, optKey ...[]byte) ([]byte, error) {
	switch prefix {
	case "v10", "v20":
	default:
		return nil, fmt.Errorf("unsupported encrypted value prefix %q on Windows", prefix)
	}

	if len(encrypted) < 3+cbcIVSize+gcmTagSize {
		return nil, fmt.Errorf("encrypted value too short for GCM: %d bytes", len(encrypted))
	}

	var key []byte
	if len(optKey) > 0 {
		key = optKey[0]
	} else {
		secret, err := osCryptKey()
		if err != nil {
			return nil, err
		}
		key = deriveKey(secret)
	}
	if len(key) != 32 {
		return nil, fmt.Errorf("Windows key must be 32 bytes, got %d", len(key))
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("aes cipher: %w", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		return nil, fmt.Errorf("gcm: %w", err)
	}

	nonce := encrypted[3 : 3+cbcIVSize]
	sealed := encrypted[3+cbcIVSize:]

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

func decryptCBC(encrypted []byte, prefix string, optKey ...[]byte) ([]byte, error) {
	switch prefix {
	case "v10", "v11":
	default:
		return nil, fmt.Errorf("unsupported encrypted value prefix %q on %s", prefix, runtime.GOOS)
	}

	if len(encrypted) < 3+cbcIVSize+cbcKeySize {
		return nil, fmt.Errorf("encrypted value too short for CBC: %d bytes", len(encrypted))
	}

	var key []byte
	if len(optKey) > 0 {
		key = optKey[0]
	} else {
		secret, err := osCryptKey()
		if err != nil {
			return nil, err
		}
		key = deriveKey(secret)
	}

	// Chromium on Linux/macOS prepends 16 bytes of metadata after the version
	// prefix; the actual CBC ciphertext starts after those bytes.
	ciphertext := encrypted[3+cbcIVSize:]

	iv := make([]byte, cbcIVSize)
	for i := range iv {
		iv[i] = 0x20 // space
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		return nil, fmt.Errorf("aes cipher: %w", err)
	}
	mode := cipher.NewCBCDecrypter(block, iv)

	plaintext := make([]byte, len(ciphertext))
	mode.CryptBlocks(plaintext, ciphertext)

	// Strip PKCS7 padding.
	if len(plaintext) == 0 {
		return nil, fmt.Errorf("empty plaintext after CBC decrypt")
	}
	padLen := int(plaintext[len(plaintext)-1])
	if padLen < 1 || padLen > cbcKeySize || padLen > len(plaintext) {
		return nil, fmt.Errorf("invalid PKCS7 padding: %d", padLen)
	}
	plaintext = plaintext[:len(plaintext)-padLen]

	// Strip the 16-byte host hash prepended to the plaintext.
	if len(plaintext) <= plaintextHashLen {
		return nil, fmt.Errorf("plaintext too short for host hash: %d bytes", len(plaintext))
	}
	plaintext = plaintext[plaintextHashLen:]

	return plaintext, nil
}
