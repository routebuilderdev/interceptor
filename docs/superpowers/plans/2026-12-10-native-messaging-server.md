# Native Messaging Server Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Serve native-messaging `get_cookies` requests over stdio with correlated responses, concurrent handling, and a 30-second in-memory cache.

**Architecture:** Reuse `readMessage`, `writeMessage`, and `readCookies`. A connection loop reads frames sequentially and handles requests concurrently; one write mutex keeps output frames intact, and a wait group drains handlers before stdin-close shutdown. A small mutex-protected map caches immutable cookie slices by exact URL. Chrome's client-first framed exchange is the handshake; no unsolicited startup response is added.

**Tech Stack:** Go 1.27+, standard library, existing Chrome native-messaging codec.

**Spec:** `handoffs/handoff-t3a.md` and GitHub issue #4.

## Global Constraints

- Request: `{type:"get_cookies", url:"https://...", request_id:"..."}`.
- Response: `{type:"cookies", request_id:"...", cookies:[...]}` with all cookie fields from the handoff.
- Cache hits use a 30-second TTL; no persistent cache or new dependency.
- No-argument execution serves stdio; existing CLI actions remain available.
- Closing stdin drains in-flight requests and exits without a fatal error.

## Review Focus

- Empty results must encode as `"cookies":[]`, not a missing or null field (Task 2).
- Concurrent responses must remain whole frames and retain their request IDs (Task 2).
- Expired entries must be refreshed rather than returned (Task 1).
- EOF with in-flight reads must wait for their responses (Task 2).
- Cookie `domain`, `path`, and `partitionKey` must always be present in JSON (Task 3).

---

### Task 1: TTL Cookie Cache

**Files:** Create `cache.go` and `cache_test.go`.

**Interfaces:** Produces `newCookieCache(ttl time.Duration, now func() time.Time)`, `get(url string) ([]cookie, bool)`, and `set(url string, cookies []cookie)`.

- [ ] Write failing tests for a hit, a miss, and expiration immediately after 30 seconds.
- [ ] Run `go test -run TestCookieCache` and confirm the cache is undefined.
- [ ] Implement the smallest synchronized map cache; fetch work stays outside its lock.
- [ ] Run `go test -run TestCookieCache` and confirm PASS.

### Task 2: Concurrent Stdio Server

**Files:** Create `server.go` and `server_test.go`.

**Interfaces:** Produces `newNativeServer(reader func(string) ([]cookie, error))` and `serve(io.Reader, io.Writer) error`; consumes the existing codec and Task 1 cache.

- [ ] Write failing tests for response shape/request ID, cache-hit reader count, latency bounds with a controlled reader, concurrent out-of-order responses with intact frames, unknown-request errors, and graceful EOF draining.
- [ ] Run `go test -run TestNativeServer` and confirm the server is undefined.
- [ ] Implement concurrent handlers, serialized writes, error responses, and EOF draining.
- [ ] Run `go test -run TestNativeServer` and then `go test -race -run TestNativeServer`; confirm PASS.

### Task 3: Host Entry Point and Cookie Payload

**Files:** Modify `main.go`, `main_test.go`, `cookies.go`, `cookies_test.go`, `protocol_test.go`, and `README.md`.

**Interfaces:** `run(args []string, stdin io.Reader, stdout, stderr io.Writer) int` serves when no flags are supplied; `main` passes `os.Stdin`. Existing CLI flags retain their behavior.

- [ ] Add a failing no-argument `run` protocol test and a cookie JSON field-presence test; update existing `run` calls for stdin.
- [ ] Run the focused tests and confirm no-argument serving is rejected and fields are absent.
- [ ] Wire `os.Stdin` to the native server and add `domain`, `path`, and `partitionKey` to the existing cookie model/query without changing decryption behavior.
- [ ] Run focused tests, then `gofmt`, `go test -count=1 ./...`, `go test -race -count=1 ./...`, `go vet ./...`, and `go build ./...`; confirm all PASS.
- [ ] Update stale CLI/protocol documentation, inspect the diff, and commit only T3a files.
