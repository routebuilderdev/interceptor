package main

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/rand"
	"crypto/sha256"
	"errors"
	"testing"
)

// sealCookieValue produces a v10 or v20 encrypted_value wire format using the
// given 32-byte AES-256 key, for round-trip testing of Decrypt.
func sealCookieValue(t *testing.T, version string, value string, key []byte) []byte {
	t.Helper()
	if len(key) != 32 {
		t.Fatalf("test key must be 32 bytes, got %d", len(key))
	}
	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatalf("aes.NewCipher: %v", err)
	}
	gcm, err := cipher.NewGCM(block)
	if err != nil {
		t.Fatalf("cipher.NewGCM: %v", err)
	}
	nonce := make([]byte, cookieNonceSize)
	if _, err := rand.Read(nonce); err != nil {
		t.Fatalf("rand.Read: %v", err)
	}

	plaintext := []byte(value)
	if version == "v20" {
		hostHash := sha256.Sum256([]byte("example.com"))
		plaintext = append(hostHash[:], plaintext...)
	}

	sealed := gcm.Seal(nil, nonce, plaintext, nil)
	encrypted := append([]byte(version), nonce...)
	encrypted = append(encrypted, sealed...)
	return encrypted
}

func TestDecryptRoundTripV10(t *testing.T) {
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i)
	}
	value := "session-cookie-value"
	encrypted := sealCookieValue(t, "v10", value, key)

	got, err := Decrypt(encrypted, key)
	if err != nil {
		t.Fatalf("Decrypt(v10) error = %v, want nil", err)
	}
	if string(got) != value {
		t.Errorf("Decrypt(v10) = %q, want %q", got, value)
	}
}

func TestDecryptRoundTripV20StripsHostHash(t *testing.T) {
	key := make([]byte, 32)
	for i := range key {
		key[i] = byte(i) + 1
	}
	value := "auth-token"
	encrypted := sealCookieValue(t, "v20", value, key)

	got, err := Decrypt(encrypted, key)
	if err != nil {
		t.Fatalf("Decrypt(v20) error = %v, want nil", err)
	}
	if string(got) != value {
		t.Errorf("Decrypt(v20) = %q, want %q (32-byte host hash must be stripped)", got, value)
	}
}

func TestDecryptRejectsUnknownPrefix(t *testing.T) {
	encrypted := append([]byte("v99"), make([]byte, cookieNonceSize+gcmTagSize)...)
	if _, err := Decrypt(encrypted); err == nil {
		t.Errorf("Decrypt(v99) expected error, got nil")
	}
}

func TestDecryptWithoutKeyringReturnsUnavailable(t *testing.T) {
	encrypted := sealCookieValue(t, "v10", "value", make([]byte, 32))
	_, err := Decrypt(encrypted)
	if !errors.Is(err, errKeyUnavailable) {
		t.Errorf("Decrypt() without keyring = %v, want errKeyUnavailable", err)
	}
}

func TestDecryptRejectsTooShort(t *testing.T) {
	if _, err := Decrypt([]byte("v10")); err == nil {
		t.Errorf("Decrypt(short) expected error, got nil")
	}
}
