# Handoff: T14 — E2E Smoke Test

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/19

## Scope
Fresh Chrome profile -> run installer -> capture github.com -> replay -> export HAR -> rules -> settings.

## Acceptance Criteria
- Fresh Chrome profile -> run `install.sh`/`install.ps1` -> extension connects
- Capture `https://github.com` -> capture shows request + response + cookies (incl. HttpOnly)
- Replay captured request with modified header -> response shows modified header
- Export HAR -> open in HAR viewer -> all data present
- Add redirect rule -> verify redirect captured
- Enter license key -> Pro unlocks

## Blockers
- T8 (Replay with Overrides) merged
- T10 (Captures Manager + HAR/JSON Export/Import) merged
- T13 (Settings + License + Stripe) merged
- T12a (Windows Installer) merged
- T12b (macOS Installer) merged
- T12c (Linux Installer) merged

## Next
Done. Feature ships.
EOF