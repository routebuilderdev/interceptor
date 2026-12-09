# Handoff: T12b — macOS Installer

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/17

## Scope
Notarized `interceptor_host` binary + LaunchAgent + manifest `~/Library/Application Support/Google/Chrome/NativeMessagingHosts/com.interceptor.host.json`.

## Acceptance Criteria
- Run `install.sh` -> manifest + LaunchAgent installed -> extension connects -> cookie fetch works
- Binary notarized (Apple Developer ID), no Gatekeeper warning
- Uninstall script removes LaunchAgent + manifest + binary

## Blockers
- T3a (Native Messaging Server) merged

## Next
T14: E2E Smoke Test
EOF