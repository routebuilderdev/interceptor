# Handoff: T12c — Linux Installer

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/18

## Scope
Static `interceptor_host` binary + systemd user service + manifest `~/.config/google-chrome/NativeMessagingHosts/com.interceptor.host.json`.

## Acceptance Criteria
- Run `install.sh` -> manifest + systemd service installed -> extension connects -> cookie fetch works
- systemd service auto-starts on login, restarts on failure
- Uninstall script removes service + manifest + binary

## Blockers
- T3a (Native Messaging Server) merged

## Next
T14: E2E Smoke Test
EOF