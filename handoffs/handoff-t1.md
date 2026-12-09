# Handoff: T1 — Cookie DB Reader

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/2

## Scope
Locate Chrome cookie SQLite per OS/profile → copy to temp → open read-only → query by domain.

## Acceptance Criteria
- `./host --cookies "https://github.com"` returns JSON array with `name`, `value`, `httpOnly`, `secure`, `sameSite`, `expires` for at least one cookie
- Works on Linux/macOS/Windows (detects Default profile path)
- Temp file deleted after read

## Blockers
- T0 (Native Host Skeleton) must be merged first

## Next
T2: OS Keyring Decryption
EOF