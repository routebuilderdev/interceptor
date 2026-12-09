# Handoff: T10 — Captures Manager + HAR/JSON Export/Import

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/13

## Scope
Sidepanel tab: saved captures list, HAR 1.2 export, JSON export, HAR import, search/filter.

## Acceptance Criteria
- Export captures -> `.har` file loads in HAR viewer with full req/res/cookies
- Import HAR -> captures appear in list, replay works
- Search by URL, method, status, time range works

## Blockers
- T7 (Live Capture List) merged

## Next
T13: Settings + License + Stripe
T14: E2E Smoke Test
EOF