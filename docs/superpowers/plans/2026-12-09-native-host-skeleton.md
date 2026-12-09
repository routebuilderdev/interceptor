# Native Host Skeleton Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build the T0 stdlib-only Go native host skeleton with CLI flags, manifest generation, JSON native-messaging framing, tests, and three cross-compilation targets.

**Architecture:** One `main` package keeps the CLI and embedded manifest generator in `main.go` and the native-messaging codec in `protocol.go`. Cookie reading, decryption, serving, and caching remain explicit structured-error stubs or later-ticket work; no external dependencies are introduced.

**Tech Stack:** Go 1.27+, standard library, Make, Chrome native messaging (32-bit native-endian length prefix plus UTF-8 JSON).

**Spec:** `handoffs/handoff-t0.md`; protocol shapes are taken from `handoffs/handoff-t3a.md` without implementing its server.

## Global Constraints

- Create `go.mod`, `main.go`, `manifest.template.json`, `Makefile`, and `README.md`.
- Use Go 1.27+ and no dependencies outside the standard library for T0.
- Use manifest name `com.interceptor.host`, type `stdio`, and placeholder origin `chrome-extension://EXTENSION_ID/`.
- `./host --manifest` must emit valid JSON with the current executable's absolute path.
- `./host --test-decrypt github.com` must emit `{"error":"..."}` until T2.
- `go build` must default to the binary name `host`/`host.exe`, so the root module path is `host`.
- Do not implement T1 database access, T2 decryption, or the T3a stdio server/cache.

## Review Focus

- Windows executable paths contain backslashes: manifest generation must JSON-escape them (Task 1 test).
- Empty, malformed, oversized, and truncated frames must return errors rather than panic or allocate beyond the 64 MiB request limit (Task 2 tests).
- Responses larger than Chrome's 1 MiB host-to-extension limit must be rejected (Task 2 test).
- Missing or conflicting CLI actions must fail with usage instead of silently selecting one (Task 1 tests).
- Placeholder origin must remain visible and documented so T-Ext cannot accidentally be treated as already configured (Tasks 1 and 3).

---

### Task 1: CLI and Manifest Generator

**Files:**
- Create: `go.mod`
- Create: `main.go`
- Create: `manifest.template.json`
- Create: `main_test.go`

**Interfaces:**
- Produces: `run(args []string, stdout, stderr io.Writer) int` for CLI dispatch.
- Produces: `writeManifest(w io.Writer, executablePath string) error` for manifest generation.
- Produces: `writeError(w io.Writer, message string) error` for structured CLI errors.
- Consumes: no earlier tasks.

- [ ] **Step 1: Write failing CLI and manifest tests**

Test `writeManifest` with `C:\interceptor\host.exe`; decode its output and assert name `com.interceptor.host`, non-empty description, exact escaped path round-trip, type `stdio`, and exactly `["chrome-extension://EXTENSION_ID/"]`. Test `--cookies https://github.com` for a successful empty JSON array and `--test-decrypt github.com` for one JSON object containing a non-empty `error`. Test no flags and two action flags for a non-zero exit and usage on stderr.

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./...`
Expected: FAIL because `main.go` and the tested functions do not exist.

- [ ] **Step 3: Implement the minimal CLI and manifest generator**

Create module `host` with `go 1.27`. Embed `manifest.template.json`, decode it into a manifest struct, replace `path` with `os.Executable()`, and encode it as indented JSON. Use a `flag.FlagSet` inside `run`, require exactly one explicitly supplied action flag, emit an empty array for the T1 cookie stub, and emit a structured T2 not-implemented error for test decryption. `main` exits with the returned status; diagnostics other than JSON command results go to stderr.

- [ ] **Step 4: Run tests to verify they pass**

Run: `go test ./...`
Expected: PASS.

### Task 2: Length-Prefixed JSON Protocol

**Files:**
- Create: `protocol.go`
- Create: `protocol_test.go`

**Interfaces:**
- Produces: `readMessage(r io.Reader, v any) error`.
- Produces: `writeMessage(w io.Writer, v any) error`.
- Produces: T3a's request fields `type`, `url`, and `request_id`, plus response fields `type`, `request_id`, `cookies`, and `error` without implementing a server loop.
- Consumes: standard-library `encoding/binary`, `encoding/json`, and `io`.

- [ ] **Step 1: Write failing protocol tests**

Round-trip a `get_cookies` request with Unicode JSON and assert the four-byte prefix uses `binary.NativeEndian` and the UTF-8 payload byte length. Verify response round-trip, truncated header/payload errors, invalid JSON errors, an incoming length of 64 MiB+1 being rejected before payload allocation, and an outgoing payload over 1 MiB being rejected. Include a short-write test.

- [ ] **Step 2: Run tests to verify they fail**

Run: `go test ./...`
Expected: FAIL because the protocol implementation does not exist.

- [ ] **Step 3: Implement the minimal native-messaging codec**

Read exactly four prefix bytes, decode native-endian `uint32`, reject lengths above 64 MiB, read exactly that many bytes, and unmarshal JSON. Marshal responses, reject payloads above 1 MiB, prefix with native-endian length, and detect short writes. Define only the request/response envelopes needed by the agreed protocol; leave cookie payload typing to T1/T3a.

- [ ] **Step 4: Run tests to verify they pass**

Run: `go test ./...`
Expected: PASS.

### Task 3: Build Automation, Documentation, and Acceptance Verification

**Files:**
- Create: `Makefile`
- Create: `README.md`
- Create: `.gitignore`

**Interfaces:**
- Consumes: Tasks 1 and 2.
- Produces: `make build`, `make test`, and `make cross-build` commands.

- [ ] **Step 1: Add minimal build commands and usage documentation**

Make the build targets use the handoff's exact `go build` commands. Document all three flags, structured stub behavior, protocol limits, placeholder-origin replacement at T-Ext, and the fact that serving starts at T3a. Ignore `host`, `host.exe`, and the project-local `.tools/` verification toolchain.

- [ ] **Step 2: Run unit tests and static checks**

Run: `go test ./...` and `go vet ./...`
Expected: both PASS with no findings.

- [ ] **Step 3: Verify CLI acceptance behavior**

Build `./host`; parse `./host --manifest` as JSON and assert all required fields and an absolute existing executable path. Run `./host --test-decrypt github.com` and assert stdout is a JSON object with a non-empty `error`.

- [ ] **Step 4: Verify all required cross-build commands**

Run `GOOS=windows GOARCH=amd64 go build`, confirm `host.exe`; run `GOOS=darwin GOARCH=arm64 go build`, confirm `host` is a Mach-O ARM64 binary; run `GOOS=linux GOARCH=amd64 go build`, confirm `host` is a Linux AMD64 binary and executes.
