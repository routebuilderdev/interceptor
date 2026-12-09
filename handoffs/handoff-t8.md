# Handoff: T8 — Replay with Overrides

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/12

## Scope
Click Replay -> fetch with original + edited headers/body/cookies -> show response in drawer.

## Acceptance Criteria
- Click Replay on captured POST -> modify header `X-Test: 1` -> response shows modified header
- Modified cookies sent with request (native host not needed for replay)
- Response displayed in same drawer

## Blockers
- T7 (Live Capture List) merged
- T3a (Native Messaging Server) merged

## Next
T14: E2E Smoke Test
EOF