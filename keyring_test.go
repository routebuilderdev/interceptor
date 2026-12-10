package main

import (
	"crypto/aes"
	"crypto/cipher"
	"errors"
	"testing"
)

const testMetadataSize = 16

// sealCookieValueCBC produces a Linux/macOS v10/v11 encrypted_value wire
// format: [0:3] prefix, [3:19] 16-byte metadata, [19:n] AES-128-CBC
// ciphertext (IV = 16 space bytes), plaintext prefixed with a 16-byte host
// hash. Returns the encrypted bytes and the 16-byte AES key used.
func sealCookieValueCBC(t *testing.T, version, value string, key []byte) []byte {
	t.Helper()
	if len(key) != cbcKeySize {
		t.Fatalf("test key must be %d bytes, got %d", cbcKeySize, len(key))
	}

	block, err := aes.NewCipher(key)
	if err != nil {
		t.Fatalf("aes.NewCipher: %v", err)
	}

	iv := make([]byte, cbcIVSize)
	for i := range iv {
		iv[i] = 0x20 // space
	}

	// Plaintext is prefixed with a 16-byte host hash.
	hostHash := make([]byte, plaintextHashLen)
	copy(hostHash, []byte("example.com-host"))

	plaintext := append(hostHash, []byte(value)...)

	// Pad to AES block size with PKCS7.
	padLen := cbcKeySize - (len(plaintext) % cbcKeySize)
	if padLen == 0 {
		padLen = cbcKeySize
	}
	for i := 0; i < padLen; i++ {
		plaintext = append(plaintext, byte(padLen))
	}

	mode := cipher.NewCBCEncrypter(block, iv)
	ciphertext := make([]byte, len(plaintext))
	mode.CryptBlocks(ciphertext, plaintext)

	// Wire format: prefix + 16-byte metadata + ciphertext.
	metadata := make([]byte, testMetadataSize)
	encrypted := append([]byte(version), metadata...)
	encrypted = append(encrypted, ciphertext...)
	return encrypted
}

// makeTestKey returns a deterministic 16-byte key for testing.
func makeTestKey() []byte {
	key := make([]byte, cbcKeySize)
	for i := range key {
		key[i] = byte(i + 1)
	}
	return key
}

func TestDecryptCBCRoundTripV11(t *testing.T) {
	key := makeTestKey()
	value := "session-cookie-value"
	encrypted := sealCookieValueCBC(t, "v11", value, key)

	got, err := Decrypt(encrypted, key)
	if err != nil {
		t.Fatalf("Decrypt(v11) error = %v, want nil", err)
	}
	if string(got) != value {
		t.Errorf("Decrypt(v11) = %q, want %q (16-byte host hash must be stripped)", got, value)
	}
}

func TestDecryptCBCRoundTripV10(t *testing.T) {
	key := makeTestKey()
	value := "auth-token"
	encrypted := sealCookieValueCBC(t, "v10", value, key)

	got, err := Decrypt(encrypted, key)
	if err != nil {
		t.Fatalf("Decrypt(v10) error = %v, want nil", err)
	}
	if string(got) != value {
		t.Errorf("Decrypt(v10) = %q, want %q", got, value)
	}
}

func TestDecryptCBCRejectsUnknownPrefix(t *testing.T) {
	key := makeTestKey()
	encrypted := sealCookieValueCBC(t, "v99", "value", key)
	if _, err := Decrypt(encrypted, key); err == nil {
		t.Errorf("Decrypt(v99) expected error, got nil")
	}
}

func TestDecryptCBCRejectsTooShort(t *testing.T) {
	if _, err := Decrypt([]byte("v11"), makeTestKey()); err == nil {
		t.Errorf("Decrypt(short) expected error, got nil")
	}
}

func TestDecryptWithoutKeyringReturnsUnavailable(t *testing.T) {
	// Skip if the keyring is reachable on this machine.
	if _, err := osCryptKey(); err == nil {
		t.Skip("keyring is reachable on this machine")
	}

	key := makeTestKey()
	encrypted := sealCookieValueCBC(t, "v11", "value", key)
	_, err := Decrypt(encrypted)
	if !errors.Is(err, errKeyUnavailable) {
		t.Errorf("Decrypt() without keyring = %v, want errKeyUnavailable", err)
	}
}

func TestPBKDF2Deterministic(t *testing.T) {
	password := []byte("test-password")
	k1 := pbkdf2(password, []byte("saltysalt"), pbkdf2IterLinux, cbcKeySize)
	k2 := pbkdf2(password, []byte("saltysalt"), pbkdf2IterLinux, cbcKeySize)
	if string(k1) != string(k2) {
		t.Error("pbkdf2 is not deterministic")
	}
	if len(k1) != cbcKeySize {
		t.Errorf("pbkdf2 key length = %d, want %d", len(k1), cbcKeySize)
	}
}

func TestPBKDF2MacOSUsesMoreIterations(t *testing.T) {
	password := []byte("test-password")
	kLinux := pbkdf2(password, []byte("saltysalt"), pbkdf2IterLinux, cbcKeySize)
	kMacOS := pbkdf2(password, []byte("saltysalt"), pbkdf2IterMacOS, cbcKeySize)
	if string(kLinux) == string(kMacOS) {
		t.Error("Linux and macOS PBKDF2 should differ due to iteration count")
	}
}
