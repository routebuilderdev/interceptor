# Handoff: T4 — Offscreen Document + Port

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/6

## Scope
`offscreen.ts`: persistent `chrome.runtime.connectNative("com.interceptor.host")`, reconnect on disconnect, message router (extension <-> host).

## Acceptance Criteria
- Port stays open 10 min idle; reconnects on `onDisconnect`
- `chrome.runtime.sendMessage({type:"native", payload:{...}})` -> offscreen forwards to host -> returns response to background
- Handles multiple concurrent requests (request_id correlation)

## Blockers
- T3a (Native Messaging Server) merged
- T-Ext (Extension Scaffold) merged

## Next
T6b: Offscreen -> Native Host Cookie Fetch
EOF