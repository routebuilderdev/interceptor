//go:build !windows && !darwin && !linux

package main

// osCryptKey is a no-op on platforms without a supported OS keyring backend,
// so callers degrade gracefully to the ciphertext fallback.
func osCryptKey() ([]byte, error) {
	return nil, errKeyUnavailable
}
