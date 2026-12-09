# Handoff: T0 — Native Host Skeleton

## Ticket
**GitHub:** https://github.com/routebuilderdev/interceptor/issues/1

## Destination (from Spec)
A Go native messaging host binary that reads Chrome's cookie SQLite, decrypts via OS keyring, and serves cookies to the Chrome extension via native messaging (stdio JSON).

## Scope (This Ticket Only)
- `main.go` — CLI entry, flag parsing (`--manifest`, `--cookies <url>`, `--test-decrypt <domain>`)
- `manifest.json` template for native messaging host registration
- JSON request/response protocol (length-prefixed JSON over stdin/stdout)
- Cross-compile: `GOOS=windows GOARCH=amd64 go build`, `GOOS=darwin GOARCH=arm64 go build`, `GOOS=linux GOARCH=amd64 go build`

## Acceptance Criteria (Falsifiable)
1. `./host --manifest` writes valid `com.interceptor.host.json` to stdout with correct `name`, `description`, `path`, `type: "stdio"`, `allowed_origins`
2. `./host --test-decrypt github.com` prints decrypted cookie value OR structured error `{"error": "..."}`
3. `GOOS=windows GOARCH=amd64 go build` produces `host.exe` on Linux host
4. `GOOS=darwin GOARCH=arm64 go build` produces `host` on Linux host
5. `GOOS=linux GOARCH=amd64 go build` produces `host` on Linux host

## Seams (Agreed)
- **Native messaging protocol** — JSON over stdin/stdout. Test: `./host --cookies "https://github.com"` returns JSON array.

## Out of Scope (v1)
- Cookie DB reader (T1)
- OS keyring decryption (T2)
- stdio server/cache (T3a)
- Extension (T-Ext)

## Blockers
None. This is the root ticket.

## Context for Agent
- Repo: `routebuilderdev/interceptor` (private → public)
- This is the FIRST ticket. Create `go.mod`, `main.go`, `manifest.template.json`, `Makefile`, `README.md`.
- Language: Go 1.27+
- No external dependencies beyond stdlib + `golang.org/x/sys/windows` (CGO for DPAPI, added in T2).

## Handoff Artifact
Next ticket: **T1 — Cookie DB Reader** (blocked by this one).
EOF