# Handoff: T9 — Rules Editor (DNR)

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/14

## Scope
Sidepanel tab: add/edit/delete DNR rules (redirect, mock, modify headers, delay, block, map local). Match by URL pattern, method, resource type.

## Acceptance Criteria
- Add redirect `example.com/* -> localhost:3000/*` -> visit `example.com/foo` -> capture shows redirect to `localhost:3000/foo`
- Add mock response -> request returns mocked body/status/headers
- Modify headers rule -> captured request shows modified headers

## Blockers
- T6a (DNR Listener + Request Extraction) merged

## Next
T14: E2E Smoke Test
EOF