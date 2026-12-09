# Handoff: T7 — Live Capture List

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/11

## Scope
Sidepanel tab: real-time table (URL, method, status, time, cookie count). Click -> detail drawer (req/res headers, body, cookies). Replay button.

## Acceptance Criteria
- Open sidepanel -> captures appear in real time (<200ms after capture)
- Click row -> drawer shows req/res headers, body, cookies (decrypted values visible)
- Replay button visible, clickable

## Blockers
- T6d (Capture Assembly) merged

## Next
T8: Replay with Overrides
T10: Captures Manager + HAR/JSON Export/Import
EOF