# T6a DNR Listener + Request Extraction Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Implement all six T6a rule types and full request-capture events using DNR, webRequest, and fetch/XHR page interception, proven in real Chromium.

**Architecture:** The side panel adds validated high-level rules through the background. DNR executes redirect/block/map-local/header rules while webRequest builds one capture with full per-hop data per request ID. A MAIN-world `@mswjs/interceptors` preset handles one mock plus one delay for fetch/XHR, with an ISOLATED storage/message bridge and acknowledged delay correlation.

**Tech Stack:** TypeScript, Manifest V3, Chrome DNR/webRequest/storage/content scripts, `@mswjs/interceptors`, Vitest, Playwright Chromium, existing CRXJS/Vite build.

**Spec:** `docs/superpowers/specs/2026-12-17-dnr-request-extraction-design.md`

## Global Constraints

- Work only on branch `t6a-dnr-request-extraction` in this worktree; do not touch the stale T3a checkout or untracked root `AGENTS.md`.
- Chrome minimum remains `116`; do not add `chrome.debugger`, `declarativeNetRequestFeedback`, or a third-party delay service.
- T6a adds no visual rules editor, capture table, IndexedDB capture writes, response assembly, cookies, or native-host changes.
- Only `sidepanel.html` may add rules. Content scripts may only submit captures/delay notifications and can never invoke privileged routes.
- Rule conditions are exactly `regexFilter`, optional `requestMethods`, and optional `resourceTypes`; delays are integers from 0 through 5000 ms.
- One page request selects one mock and one delay by descending priority then ascending ID; delay runs first and delays never accumulate.
- A network capture has one top-level record per Chrome `requestId` and one full `hops` entry per HTTP exchange. Emit on terminal events, including terminal `data:` redirects.
- Raw body/header bytes are base64-preserved; readable UTF-8 text is included when available. Do not claim unavailable wire headers are complete.
- Mock/delay coverage is fetch/XHR only. Delay notifications require a background acknowledgement within 250 ms and all async paths recheck request abortion.
- Follow red-green slices: run each new test before implementation, then the single file after implementation, and typecheck frequently.
- Git commits contain plain technical descriptions only. Do not use `gh`; open the final PR through GitHub's web UI.

## Review Focus

- Duplicate IDs and storage failures: Task 1 tests rejection and best-effort DNR rollback so registry state cannot silently diverge.
- Redirects and terminal edge cases: Task 2 tests two hops, `data:` termination, blocked requests, and per-hop body/header preservation.
- Forged senders: Task 3 tests content-script `rules:add` rejection and native-route preservation.
- Cancellation/races: Task 4 tests abort during delay, acknowledgement timeout, and notification acknowledgement before real network.
- Binary/early inputs: Task 2 tests non-UTF-8 raw bytes; Task 4 tests initial bridge readiness; Task 5 exercises real fetch and XHR rather than assuming equivalent behavior.

---

### Task 1: Rule Contract, Matching, and Storage/DNR Service

**Files:**
- Create: `src/rules.ts`, `tests/rules.test.ts`
- Documentation: `docs/superpowers/specs/2026-12-17-dnr-request-extraction-design.md`, `docs/superpowers/plans/2026-12-17-dnr-request-extraction.md`

**Interfaces:**
- Produces: `InterceptorRule`, `RuleCondition`, `RuleAction`, `RuleSummary`, `RequestMatchDetails`.
- Produces: `validateRule(value: unknown): InterceptorRule`, `toDnrRule(rule: InterceptorRule): chrome.declarativeNetRequest.Rule | null`.
- Produces: `matchRules(rules: readonly InterceptorRule[], details: RequestMatchDetails): RuleSummary[]` and `selectPageRules(rules, details): { mock?: InterceptorRule; delay?: InterceptorRule }`.
- Produces: `createRuleService({ storage, dnr }): { getRules(): Promise<readonly InterceptorRule[]>; addRule(value: unknown): Promise<InterceptorRule> }`, using `chrome.storage.local` key `rules` and `isRegexSupported()` before registration.

- [ ] **Step 1: Commit the approved design documents.** Stage only the design and this plan; commit `Document T6a hybrid interception design`.
- [ ] **Step 2: Write failing contract tests.** Cover all four DNR translations, `null` for mock/delay, redirect/map-local URL rules, mock status/body/headers, 0/5000/5001 ms delays, invalid IDs/conditions/actions, duplicate IDs, storage rollback, regex rejection, method/resource matching, and priority/ID selection.
- [ ] **Step 3: Verify red.** Run `npx vitest run tests/rules.test.ts`; expect missing-module failure.
- [ ] **Step 4: Implement the rule model and service.** Use native DNR condition/action types where possible. `mapLocal` permits only HTTP loopback URLs (`localhost`, `127.0.0.1`, `[::1]`); `redirect` permits HTTP(S). Cache rules after first storage read and update cache only after successful persistence. Remove the new dynamic rule if storage fails after a DNR add.
- [ ] **Step 5: Verify green and types.** Run `npx vitest run tests/rules.test.ts` and `npm run typecheck`; expect PASS.
- [ ] **Step 6: Commit the slice.** Stage only Task 1 source/tests and commit `Add interception rule registration`.

### Task 2: Request Types and WebRequest Capture State Machine

**Files:**
- Create: `src/capture-types.ts`, `src/request-capture.ts`, `tests/request-capture.test.ts`

**Interfaces:**
- Produces: `CapturedHeader`, `CapturedBody`, `RequestHop`, `CapturedRequest`, `PageApplication`, `PageCapture`, `PageSender`.
- `CapturedRequest` has top-level `requestId`, `url`, `finalUrl`, `method`, `headers`, `body?`, `tabId`, `frameId`, `initiator?`, `resourceType`, `timestamp`, `hops`, `matchedRules`, `appliedRules`, and optional `error`.
- Produces: `createRequestCapture({ getRules, emit }): { onBeforeRequest(details): void; onSendHeaders(details): void; onBeforeRedirect(details): Promise<void>; onCompleted(details): Promise<void>; onErrorOccurred(details): Promise<void>; onPageApplication(value, sender): void; onPageCapture(value, sender): Promise<void> }`.
- `PageCapture` carries request fields and page-reported `appliedRules`; `onPageCapture` recomputes `matchedRules` from the background registry because MAIN receives only mock/delay rules.

- [ ] **Step 1: Write failing event-seam tests.** Drive the public handlers with fake Chrome details. Assert full fields, raw/form bodies, base64 non-UTF-8 data, final request headers, two redirect hops in one capture, terminal `data:` redirect, block/error emission, no duplicate terminal emission, state cleanup, delay FIFO correlation and 30-second expiry, plus background recomputation of DNR-backed matches for a page mock.
- [ ] **Step 2: Verify red.** Run `npx vitest run tests/request-capture.test.ts`; expect missing-module failure.
- [ ] **Step 3: Implement capture types and state.** Create/update state synchronously on request events and chain asynchronous rule-match promises so terminal events cannot race initial storage reads. Preserve each hop independently, union rule summaries, consume acknowledged page applications by tab/frame/method/URL, recompute mock matches from the full background registry, and emit page mocks immediately with a `page:` request ID.
- [ ] **Step 4: Verify green and types.** Run `npx vitest run tests/request-capture.test.ts tests/rules.test.ts` and `npm run typecheck`; expect PASS.
- [ ] **Step 5: Commit the slice.** Stage only Task 2 files and commit `Add webRequest capture extraction`.

### Task 3: Trusted Background Routing and Manifest Observation

**Files:**
- Modify: `src/background.ts`, `manifest.json`, `tests/background.test.ts`, `tests/manifest.test.ts`

**Interfaces:**
- Consumes: Task 1 `createRuleService`; Task 2 `createRequestCapture` and page contracts.
- Accepts: `{ type: "rules:add", rule: unknown }` only from exact sidepanel URL; returns `{ type: "rule", rule: InterceptorRule }` or `{ type: "error", error: string }`.
- Accepts: `{ type: "capture:page", capture: PageCapture }` and `{ type: "capture:page-application", application: PageApplication }` only when `sender.tab` exists. Delay application responds `{ type: "ack", notificationId: string }` after synchronous recording.
- Emits: `{ type: "capture:request", capture: CapturedRequest }`; no receiver is not an error.

- [ ] **Step 1: Extend failing background/manifest tests.** Require `webRequest`, correct listener options (`requestBody`/`requestHeaders`/`extraHeaders`), sidepanel-only add success, content-script add rejection, page-sender requirements, synchronous delay acknowledgement, and capture broadcast. Keep every existing native/offscreen test unchanged in meaning.
- [ ] **Step 2: Verify red.** Run `npx vitest run tests/background.test.ts tests/manifest.test.ts`; expect missing permission/routes/listeners.
- [ ] **Step 3: Compose the background entrypoint.** Construct services once, register webRequest listeners synchronously with `{ urls: ["<all_urls>"] }`, and extend the existing runtime listener without changing native routing behavior. Return literal `true` for async rule responses and ignore absent capture receivers.
- [ ] **Step 4: Verify green and build.** Run the Step 2 tests, `npm test`, `npm run typecheck`, and `npm run build`; expect PASS.
- [ ] **Step 5: Commit the slice.** Stage only Task 3 files and commit `Route interception messages in background`.

### Task 4: MAIN-World Interception and ISOLATED Bridge

**Files:**
- Create: `src/page-interceptor.ts`, `src/page-main.ts`, `src/content-bridge.ts`, `tests/page-interceptor.test.ts`, `tests/content-bridge.test.ts`
- Modify: `manifest.json`, `tests/manifest.test.ts`, `package.json`, `package-lock.json`

**Interfaces:**
- Produces: `installPageInterceptor({ emitCapture, emitApplication }): { setRules(rules: readonly InterceptorRule[]): void; dispose(): void }`.
- `emitCapture(capture: PageCapture): void`; `emitApplication(application: PageApplication): Promise<boolean>` resolves only after the Task 3 acknowledgement, or after the 250 ms fail-open timeout.
- Bridge messages are namespaced `interceptor:rules`, `interceptor:ready`, `interceptor:capture`, and `interceptor:application`/`interceptor:application-ack`; only mock/delay rules enter MAIN.

- [ ] **Step 1: Install the approved interceptor and write failing tests.** Run `npm install @mswjs/interceptors`. Test mock status/body/headers and request capture through real Node fetch, delay before a loopback server, mock+delay selection, acknowledgement before server hit, timeout fail-open, abort during delay without a later hit, and fail-open on unexpected matching errors. Test bridge initial rules/ready, storage updates, capture relay, and application acknowledgement.
- [ ] **Step 2: Verify red.** Run `npx vitest run tests/page-interceptor.test.ts tests/content-bridge.test.ts`; expect missing-module/behavior failures.
- [ ] **Step 3: Implement page and bridge entrypoints.** Use `@mswjs/interceptors/presets/browser`. Recheck `request.signal.aborted` after body reads, delay, and acknowledgement. MAIN responds to rules with `interceptor:ready`; the bridge reads storage once and subscribes to `chrome.storage.onChanged`. Register both scripts for HTTP(S), all frames, `document_start`, with MAIN/ISOLATED worlds.
- [ ] **Step 4: Verify green and build.** Run the Step 2 tests, `npm test`, `npm run typecheck`, and `npm run build`; expect PASS and emitted content scripts.
- [ ] **Step 5: Commit the slice.** Stage only Task 4 files and commit `Add fetch and XHR interception`.

### Task 5: Real Chromium Six-Action Acceptance

**Files:**
- Modify: `tests/e2e/extension.spec.ts`, `playwright.config.ts` only if the expanded test needs a larger timeout

**Interfaces:**
- Consumes: all prior runtime messages and capture events; no production UI or test-only production globals.

- [ ] **Step 1: Write the failing browser acceptance.** Start a loopback HTTP server with fixture/echo/target endpoints. From the real side panel, install capture listeners and add distinct rules for redirect, modify-request-header, fetch mock, XHR mock, delay, block, and map-local. Use `page.addInitScript` only in the test to observe `interceptor:ready` before requests.
- [ ] **Step 2: Verify red on the new assertions.** Run `npm run build && CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`; expect missing capture/rule behavior, not an extension-load failure.
- [ ] **Step 3: Fix only demonstrated integration defects.** Preserve the approved architecture; do not weaken assertions to pass. Verify dynamic DNR rules through the service worker, redirect/map-local destinations, modified request headers, mock bodies/status/headers without server hits, delay timing and applied metadata, block failure, and one capture with all redirect hops.
- [ ] **Step 4: Assert the complete request contract.** On a POST capture assert URL, method, request headers/body, positive tab ID, frame ID, loopback initiator, resource type, numeric timestamp, request ID, matched/applied rule IDs, and no browser errors.
- [ ] **Step 5: Verify the browser slice.** Repeat the Step 2 command; expect PASS. Run `npm test` and `npm run typecheck`; expect PASS.
- [ ] **Step 6: Commit the slice.** Stage only browser-test changes and commit `Cover interception behavior in Chromium`.

### Task 6: Full Verification and Delivery

**Files:**
- Review only: all T6a changes

- [ ] **Step 1: Run the complete suite.** Run `npm test`, `npm run typecheck`, `npm run build`, `CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`, `go test -count=1 ./...`, `go vet ./...`, and `go build ./...`; every command must exit 0.
- [ ] **Step 2: Inspect the delivery diff.** Run `git diff --check`, `git status --short`, `git diff origin/main...HEAD --stat`, and review the full diff for unrelated files, secrets, generated artifacts, or permission creep.
- [ ] **Step 3: Commit remaining work and push.** Commit any final fixes with a plain technical message, then `git push origin t6a-dnr-request-extraction`. If the harness denies push, ask the maintainer to run the same command rather than bypassing the restriction.
- [ ] **Step 4: Open the PR through GitHub's web UI.** Target `main`, link issue #7, summarize the hybrid architecture and verification, and explicitly note fetch/XHR-only mock coverage plus locally matched DNR metadata. Do not start another ticket until reviewed and merged.
