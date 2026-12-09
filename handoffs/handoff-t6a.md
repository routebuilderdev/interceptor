# Handoff: T6a — DNR Listener + Request Extraction

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/7

## Scope
Service worker: dynamic DNR rule registration (redirect, mock, modify headers, delay, block, map local). Extract request: URL, method, headers, body, tab/frame IDs, initiator.

## Acceptance Criteria
- Add rule via sidepanel -> `chrome.declarativeNetRequest.updateDynamicRules` succeeds
- Request matches rule -> capture shows rule applied (redirect/mock/modify)
- Extracts full request (URL, method, headers, body, tabId, frameId, initiator, timestamp)

## Blockers
- T-Ext (Extension Scaffold) merged

## Next
T6d: Capture Assembly
T9: Rules Editor (DNR)
EOF