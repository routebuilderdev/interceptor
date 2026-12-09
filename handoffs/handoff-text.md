# Handoff: T-Ext — Extension Scaffold

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/5

## Scope
MV3 extension skeleton:
- `manifest.json` (permissions: `cookies`, `declarativeNetRequest`, `offscreen`, `sidePanel`, `storage`, `activeTab`, `scripting`, `host_permissions: ["<all_urls>"]`)
- `background.ts` (service worker entry)
- `offscreen.html` + `offscreen.ts` (connectNative, message router)
- `sidepanel.html` + `sidepanel.tsx` (React + Tailwind shell, empty tabs)
- `indexeddb.ts` (Dexie schema: captures++, rules++, settings++)
- `manifest.json` declares `offscreen` + `side_panel` + `commands` (Ctrl+Shift+I)

## Acceptance Criteria
- `npm run build` -> `dist/` loads in Chrome (Developer mode) without errors
- Sidepanel opens via toolbar icon + `Ctrl+Shift+I`
- Offscreen document loads, `connectNative("com.interceptor.host")` succeeds
- IndexedDB opens, `captures` object store exists

## Blockers
None (can start in parallel with native host work)

## Next
T4: Offscreen Document + Port
T6a: DNR Listener + Request Extraction
T6c: IndexedDB Schema + Write
EOF