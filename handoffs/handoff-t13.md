# Handoff: T13 — Settings + License + Stripe

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/15

## Scope
Sidepanel tab: native host binary picker, profile dropdown (Default only v1), license key input, capture limit indicator, Stripe webhook handler.

## Acceptance Criteria
- Enter valid license key -> Pro features unlock (unlimited captures, HAR import)
- Free tier: 51st capture blocked with toast "Upgrade to Pro"
- Stripe webhook -> license activates (simulate with `stripe CLI`)

## Blockers
- T3a (Native Messaging Server) merged
- T10 (Captures Manager + HAR/JSON Export/Import) merged

## Next
T14: E2E Smoke Test
EOF