# Handoff: T2 — OS Keyring Decryption (per OS)

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/3

## Scope
Decrypt `encrypted_value` using OS keyring:
- Windows: DPAPI via `golang.org/x/sys/windows` (CGO)
- macOS: Keychain via `security` CLI (`exec.Command`)
- Linux: libsecret via `dbus` call to `org.freedesktop.secrets`

## Acceptance Criteria
- On each OS: `./host --cookies "https://github.com"` returns decrypted `value` for HttpOnly cookie (not empty, not base64)
- Handles v10/v20 AES-256-GCM encryption
- Falls back gracefully if keyring unavailable

## Blockers
- T1 (Cookie DB Reader) merged

## Next
T3a: Native Messaging Server (stdio + cache)
EOF