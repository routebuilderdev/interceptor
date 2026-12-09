# Handoff: T6b — Offscreen -> Native Host Cookie Fetch

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/8

## Scope
Background sends request URL to offscreen -> offscreen asks native host -> returns cookies -> background attaches to capture.

## Acceptance Criteria
- Visit `https://httpbin.org/cookies/set?session=abc` -> capture includes cookie with `httpOnly: true`, decrypted value
- Native host called per request (with 30s cache)
- Errors (host not installed, decryption fail) surfaced as `cookies_error` field

## Blockers
- T4 (Offscreen Document + Port) merged
- T3a (Native Messaging Server) merged

## Next
T6d: Capture Assembly
EOF