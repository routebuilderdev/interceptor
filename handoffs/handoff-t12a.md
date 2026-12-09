# Handoff: T12a — Windows Installer

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/16

## Scope
Code-signed `interceptor_host.exe` + registry manifest `HKCU\Software\Google\Chrome\NativeMessagingHosts\com.interceptor.host`.

## Acceptance Criteria
- Run `install.ps1` (Admin) -> registry manifest written -> extension connects -> cookie fetch works
- Binary code-signed (cert), no SmartScreen warning
- Uninstall script removes registry + binary

## Blockers
- T3a (Native Messaging Server) merged

## Next
T14: E2E Smoke Test
EOF