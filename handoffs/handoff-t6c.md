# Handoff: T6c — IndexedDB Schema + Write

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/9

## Scope
Dexie schema: `captures++` (id, timestamp, request, response, cookies, metadata), `rules++`, `settings++`. Write path for capture records.

## Acceptance Criteria
- Capture record written with all fields (req, res, cookies, metadata)
- Query by URL, method, status, time range works
- 10,000 captures no perceptible lag

## Blockers
- T-Ext (Extension Scaffold) merged

## Next
T6d: Capture Assembly
EOF