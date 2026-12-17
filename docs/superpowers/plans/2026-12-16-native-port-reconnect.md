# Native Port Reconnect Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Keep the background-owned native port alive, reconnect it safely after disconnects, and preserve correlated extension/native messaging.

**Architecture:** A shared native router owns the current port, pending requests, reconnect timer, and backoff state. The background supplies a `connectNative` factory and the existing offscreen relay remains unchanged. Short timers handle host disconnects; a later native request recreates the lazy manager after a worker restart.

**Tech Stack:** TypeScript, Chrome MV3 native messaging, Vitest with fake timers, Playwright Chromium, Go 1.27+.

**Spec:** `docs/superpowers/specs/2026-12-16-native-port-reconnect-design.md`

## Global Constraints

- Do not call `chrome.runtime.connectNative()` in `src/offscreen.ts` or change the offscreen relay protocol.
- Do not automatically replay disconnected in-flight requests.
- Do not add dependencies, alarms, heartbeats, a new transport, or a handshake to the Go protocol.
- Reconnect delays are `[200, 1000, 3000, 5000]` milliseconds; repeat 5000 milliseconds after the cap. Reset attempts only after a port remains current for 1000 milliseconds.
- Keep the existing payload validation, duplicate pending-ID rejection, and `{type: "error", request_id, error}` response behavior.
- Keep routine browser tests near their current runtime; the 10-minute soak runs only with `NATIVE_IDLE_SOAK=1`.
- Do not rewrite or re-add `AGENTS.md`; keep generated files under ignored paths.

## Review Focus

- Many callers after one disconnect: expect one replacement port, not one port per caller; Task 2 Step 1 pins this.
- A persistently missing host: expect delays to escalate and remain capped, never a tight retry loop; Task 2 Step 3 pins this.
- Events from a replaced port: expect no rejected or resolved requests on the current port; Task 2 Step 5 pins this.
- A killed host or terminated worker: expect automatic host recovery and request-driven worker recovery; Task 1 browser assertions pin this.
- Ten minutes without messages: expect the same host process and a successful later request; Task 3 pins this without slowing routine CI.

---

### Task 1: Native Reconnection Through the Real Extension Path

**Files:**
- Modify: `src/native-router.ts`
- Modify: `src/background.ts:1-14`
- Modify: `tests/native-router.test.ts`
- Modify: `tests/e2e/extension.spec.ts`

**Interfaces:**
- Consumes: `chrome.runtime.connectNative("com.interceptor.host")` and the existing `NativePayload` interface.
- Produces: `createNativeRouter(connect: () => chrome.runtime.Port): { forward(payload: NativePayload): Promise<unknown> }`.
- The router connects during creation, rejects all pending requests on the current port's disconnect, and makes one new connection after 200 milliseconds.

- [ ] **Step 1: Write the failing Chromium recovery assertions**

In `tests/e2e/extension.spec.ts`, point the profile-local native manifest to a test-owned executable wrapper that writes its PID into the disposable profile and then runs `exec .tools/interceptor-host "$@"` with the absolute host path. After the existing native round trip, terminate that PID with Node's `process.kill(pid, "SIGTERM")` and assert that a different PID appears. Send a second correlated request and expect the normal `get_cookies requires a URL` host response. Use CDP `Target.getTargets` and `Target.closeTarget` for the extension service-worker target, then send another request and expect the same correlated response without recreating the panel or offscreen document.

Run: `npm run build && CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`
Expected: FAIL because the killed host is not automatically replaced.

- [ ] **Step 2: Write the failing router reconnect test**

Use fake timers and a factory returning `firstPort` then `secondPort`:

```ts
const pending = router.forward({ type: "get_cookies", request_id: "req-1" });
firstPort.emitDisconnect();
await expect(pending).rejects.toThrow("Native messaging host disconnected");
await vi.advanceTimersByTimeAsync(199);
expect(connect).toHaveBeenCalledTimes(1);
await vi.advanceTimersByTimeAsync(1);
expect(connect).toHaveBeenCalledTimes(2);
```

Update the existing fake port with a disconnect emitter and migrate existing router tests to the factory interface. Run `npx vitest run tests/native-router.test.ts`; expect FAIL because the current API accepts a port and never reconnects.

- [ ] **Step 3: Implement the smallest reconnecting router and background factory**

In `src/native-router.ts`, accept the factory from the Interfaces block, attach listeners using the created port's identity, reject pending requests on disconnect, and schedule one 200 millisecond reconnection. In `src/background.ts`, pass `() => chrome.runtime.connectNative("com.interceptor.host")` without changing message handling or `src/offscreen.ts`.

Run: `npx vitest run tests/native-router.test.ts tests/background.test.ts`
Expected: PASS, including all pre-existing correlation and validation tests.

- [ ] **Step 4: Verify the browser recovery path**

Run: `npm run typecheck && npm run build && CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`
Expected: PASS; the host PID changes after the kill and both post-recovery requests receive correlated host responses.

- [ ] **Step 5: Commit the working reconnect slice**

```bash
git add src/native-router.ts src/background.ts tests/native-router.test.ts tests/e2e/extension.spec.ts
git commit -m "Add native port reconnection"
```

### Task 2: Reconnect Scheduling and Race Hardening

**Files:**
- Modify: `src/native-router.ts`
- Modify: `tests/native-router.test.ts`

**Interfaces:**
- Consumes: Task 1's `createNativeRouter(connect)` interface.
- Produces: the final delay schedule and 1000 millisecond stable-port reset defined in Global Constraints; no signature change.

- [ ] **Step 1: Write and verify the concurrent-caller failure**

After the first port disconnects, call `forward` twice before its timer fires. Assert two requests reach one immediately created replacement, responses can arrive in reverse order, and advancing beyond 5000 milliseconds creates no third port.

Run: `npx vitest run tests/native-router.test.ts -t "shares one immediate reconnect between concurrent callers"`
Expected: FAIL before immediate manual recovery and single-flight timer cancellation are implemented.

- [ ] **Step 2: Implement and verify concurrent-caller recovery**

The first caller needing a port cancels the pending timer and uses the shared connection path; subsequent callers see that port. Do not reset the reconnect attempt counter.

Run the Step 1 command again. Expected: PASS.

- [ ] **Step 3: Write and verify the backoff and stable-reset failures**

With a factory that throws `Error("host unavailable")`, use fake timers to assert connection attempts occur after 200, 1000, 3000, 5000, and 5000 milliseconds. With successful ports, assert that a port current for 1000 milliseconds resets the next disconnect delay to 200 milliseconds.

Run: `npx vitest run tests/native-router.test.ts -t "backoff"`
Expected: FAIL before capped scheduling and stable reset are implemented.

- [ ] **Step 4: Implement and verify capped scheduling**

Store the attempt index beside the single timer, repeat the final 5000 millisecond delay, and reset only when the current port survives the stability interval. Connection creation failures schedule the next delay rather than escaping the manager or creating another timer.

Run the Step 3 command again. Expected: PASS.

- [ ] **Step 5: Write and verify the stale-port failure**

Create a replacement with a pending request, then emit a response and another disconnect from the old port. Assert the replacement request remains pending until the replacement port supplies its matching response.

Run: `npx vitest run tests/native-router.test.ts -t "ignores stale port events"`
Expected: FAIL if old listeners can resolve or reject current pending requests.

- [ ] **Step 6: Implement and verify stale-event guards**

Every message, disconnect, and stability callback checks that its captured port is still current before changing requests or connection state. Always read `chrome.runtime.lastError` inside the disconnect callback before applying the identity guard.

Run: `npx vitest run tests/native-router.test.ts`
Expected: PASS for old and new tests.

- [ ] **Step 7: Run the complete task gate and commit**

Run: `npm test && npm run typecheck && npm run build && CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`
Expected: PASS.

```bash
git add src/native-router.ts tests/native-router.test.ts
git commit -m "Harden native port reconnect scheduling"
```

### Task 3: Idle Soak and Full Regression Verification

**Files:**
- Modify: `tests/e2e/extension.spec.ts`
- No production files.

**Interfaces:**
- Consumes: Task 2's recovered background-owned port and the existing Playwright profile.
- Produces: opt-in `NATIVE_IDLE_SOAK=1` coverage; routine `npm run test:e2e` behavior remains unchanged.

- [ ] **Step 1: Add the opt-in ten-minute idle assertion**

When `NATIVE_IDLE_SOAK=1`, raise only this test's timeout to 11 minutes, record the current native PID, wait 600000 milliseconds without extension messages, assert the PID is unchanged, and perform one final correlated native request. Do not add a heartbeat or test-only extension API.

Run: `npm run build && CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`
Expected: PASS without the environment variable and no ten-minute delay.

- [ ] **Step 2: Run the real idle soak**

Run: `CHROMIUM_PATH=/usr/bin/chromium NATIVE_IDLE_SOAK=1 npm run test:e2e`
Expected: PASS after ten minutes with the same native PID and a successful final response.

- [ ] **Step 3: Run every regression command**

Run and require exit 0 from each:

```bash
npm test
npm run typecheck
npm run build
go test -count=1 ./...
go vet ./...
go build ./...
git diff --check
```

- [ ] **Step 4: Inspect, commit, push, and open the PR**

Review `git status --short` and the full diff for unrelated files. Commit the soak test:

```bash
git add tests/e2e/extension.spec.ts
git commit -m "Add native port idle soak coverage"
```

Push `t4-native-port-reconnect` to origin (ask the maintainer to run the push if the command-permission policy still denies it), then open a pull request for issue #6 using the browser. The PR must explain that Chromium does not expose `connectNative` in offscreen documents, list all verification including the idle soak, and note that disconnected in-flight requests are rejected rather than replayed. Do not start another ticket until that PR is merged.
