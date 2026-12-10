# Interceptor

Native Messaging HTTP Interceptor: Chrome extension + Go native host for capturing HTTP requests with full cookie context (incl. HttpOnly) and replay/modify, without a desktop app.

## Package Manager
Go 1.27+

## Build/Typecheck
```bash
go build ./...
go vet ./...
go test -count=1 ./...
```

## Workflow Rules (from Retro)

**Rule 1 — Always `git init` + `git commit` + `git push` before starting work.**
- If repo doesn't exist locally: `git init`, then `git remote add origin https://github.com/routebuilderdev/interceptor.git`
- Commit before writing code. Push after commit.
- No exceptions. If files exist without a commit, stop and commit first.

**Rule 2 — One ticket per session. Fresh session per ticket.**
- Each session works on exactly one GitHub issue/ticket.
- Read the handoff in `handoffs/handoff-<ticket>.md` before implementing.
- Do not start T<N+1> until T<N> is committed and pushed.

**Rule 3 — Commit, push, PR.**
- Commit to current branch. Push to origin. Open PR on GitHub.
- Review and merge before starting next ticket.

**Rule 4 — Tickets in order.**
T0 → T1 → T2 → T3a → T4 → T6a → T6b → T6c → T6d → T7 → T8 → T9 → T10 → T11 → T12a/12b/12c → T13 → T14
(Per blocker chain. Do not skip.)

## T0 Status
Done — committed/pushed. See issue #1.

## Next Ticket
**T1: Cookie DB Reader** — Issue #2 → handoffs/handoff-t1.md
EOF