# Handoff: T6d — Capture Assembly

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/10

## Scope
Assemble request (T6a) + response (fetch listener) + cookies (T6b) -> single capture record -> write to IndexedDB (T6c).

## Acceptance Criteria
- Visit `https://httpbin.org/cookies/set?session=abc` -> capture appears in IDB with req + res + cookies (incl. HttpOnly)
- Response body captured (text/JSON), timing included
- No duplicate captures for same request_id

## Blockers
- T6a (DNR Listener + Request Extraction) merged
- T6b (Offscreen -> Native Host Cookie Fetch) merged
- T6c (IndexedDB Schema + Write) merged

## Next
T7: Live Capture List
EOF