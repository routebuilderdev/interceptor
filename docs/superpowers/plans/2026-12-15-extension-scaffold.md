# Extension Scaffold Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build a loadable MV3 extension with a React/Tailwind side panel, lazy offscreen native messaging, and a Dexie schema, verified in Chromium.

**Architecture:** CRXJS builds an explicit manifest and the three extension entrypoints at the repository root. The background owns side-panel/offscreen lifecycle and forwards native requests; the offscreen document owns one native port and correlates its responses. The side panel opens the shared Dexie database and exposes only empty tab shells.

**Tech Stack:** TypeScript, Vite, `@crxjs/vite-plugin`, React, Tailwind CSS, Dexie, Vitest, `fake-indexeddb`, Playwright Chromium, Go 1.27+.

**Spec:** `docs/superpowers/specs/2026-12-15-extension-scaffold-design.md` and `handoffs/handoff-text.md`.

## Implementation Amendment

Chromium 156 and Chrome for Testing 160 do not expose `chrome.runtime.connectNative` in offscreen documents. The background therefore owns the lazy native port, and the offscreen document relays `native:forward` to it as `native:host`; Task 2's correlation seam is shared by both contexts. This supersedes the original offscreen-port ownership wording. The smoke test also records the `Ctrl+Shift+I` collision and uses a profile-local user binding to exercise the same action.

## Global Constraints

- `npm run build` must produce a loadable `dist/` at the repository root.
- Include all ticket permissions plus `nativeMessaging`; `host_permissions` is exactly `["<all_urls>"]`.
- Use `_execute_action` with suggested key `Ctrl+Shift+I`, and open the side panel before creating the offscreen document.
- Create at most one offscreen document; do not add reconnect/backoff, DNR, capture writes, query indexes, or populated panel content.
- Keep a stable development extension ID in `manifest.json`; commit only its public key and make `manifest.template.json` allow that exact origin.
- Validate runtime message type, payload, and sender before native forwarding; reject duplicate pending `request_id` values.
- Routing failures use `{type: "error", request_id: string | null, error: string}`; preserve a valid incoming request ID, otherwise use `null`.
- Do not rewrite or re-add `AGENTS.md`; keep generated files under ignored `node_modules/`, `dist/`, `.test-results/`, or `.tools/`.

## Review Focus

- Concurrent action/native events must not create duplicate offscreen documents; `tests/background.test.ts` runs two creations together and expects one `createDocument` call.
- Duplicate IDs and out-of-order native responses must not cross responses; `tests/native-router.test.ts` covers duplicate rejection and two reversed responses.
- Disconnects and `postMessage` failures must reject rather than hang; `tests/native-router.test.ts` checks both and a multi-request disconnect.
- Malformed messages and content-script senders must not reach the host; `tests/offscreen.test.ts` and `tests/background.test.ts` assert an error response and no `postMessage`.
- A missing/conflicting shortcut must be visible; `tests/e2e/extension.spec.ts` checks the registered `_execute_action` shortcut in a clean Chromium profile and reports a collision separately.

---

### Task 1: MV3 Build Contract and Stable Native Identity

**Files:**
- Create: `package.json`, `package-lock.json`, `tsconfig.json`, `vitest.config.ts`, `vite.config.ts`, `manifest.json`, `offscreen.html`, `sidepanel.html`, `src/background.ts`, `src/offscreen.ts`, `src/sidepanel.tsx`, `tests/manifest.test.ts`
- Modify: `.gitignore`, `manifest.template.json`, `main_test.go:40-42`

**Interfaces:**
- Produces: source `manifest.json`; emitted `dist/manifest.json`, `dist/offscreen.html`, and `dist/sidepanel.html`; scripts `build`, `test`, and `typecheck`.
- Consumes: existing embedded `manifest.template.json` and `TestWriteManifestProducesChromeHostManifest`.

- [ ] **Step 1: Bootstrap the Node test/build package.** Create strict TypeScript and Vitest configs, with Vitest including only `tests/**/*.test.ts` so Playwright `.spec.ts` files stay separate; add the three npm scripts, install React, React DOM, and Dexie, then install Vite, CRXJS, the React/Tailwind Vite plugins, Tailwind, Chrome/React/Node types, TypeScript, and Vitest as development dependencies. Ignore `node_modules/`, `dist/`, and `.test-results/`.
- [ ] **Step 2: Write the failing manifest contract test.** Assert MV3, every required permission, `nativeMessaging`, `<all_urls>`, module background `src/background.ts`, `side_panel.default_path === "sidepanel.html"`, minimum Chrome `116`, `_execute_action.suggested_key.default === "Ctrl+Shift+I"`, and a public `key`. Derive the extension ID by hashing the decoded SPKI key with SHA-256 and mapping the first 16 bytes to `a`–`p`; assert the native template's only origin equals that ID.
- [ ] **Step 3: Verify the contract is red.** Run `npx vitest run tests/manifest.test.ts`; expect failure because `manifest.json` does not exist.
- [ ] **Step 4: Implement the smallest loadable package.** Generate a 2048-bit RSA key pair in memory with Node `crypto`, retain only the base64 SPKI public key and derived ID, and use them in `manifest.json` and `manifest.template.json`. Add CRXJS/Tailwind/React Vite plugins and an explicit root `offscreen.html` build input. Add both HTML files and empty TypeScript entrypoint placeholders; update the Go test's expected origin and diagnostic text.
- [ ] **Step 5: Verify the build contract.** Run `npx vitest run tests/manifest.test.ts`, `npm run typecheck`, `npm run build`, and `go test -count=1 -run TestWriteManifestProducesChromeHostManifest .`; expect PASS and both emitted HTML files plus `dist/manifest.json`.
- [ ] **Step 6: Commit the build slice.** Run `git diff --check`, stage only Task 1 files, and commit `Add MV3 extension build scaffold`.

### Task 2: Offscreen Native Port and Correlated Router

**Files:**
- Create: `src/native-router.ts`, `tests/native-router.test.ts`, `tests/offscreen.test.ts`
- Modify: `src/offscreen.ts`, `offscreen.html`

**Interfaces:**
- Produces: `isNativePayload(value: unknown): value is NativePayload`, where a payload is an object with nonempty string `type` and `request_id` fields.
- Produces: `createNativeRouter(port: chrome.runtime.Port): { forward(payload: NativePayload): Promise<unknown> }`.
- Consumes: `chrome.runtime.connectNative("com.interceptor.host")` and `{type: "native:forward", payload}` runtime messages.

- [ ] **Step 1: Write failing router tests.** Cover two concurrent requests resolved in reverse order, duplicate pending ID rejection, unknown response IDs leaving existing requests pending, synchronous `postMessage` failure, and disconnect rejecting every pending request.
- [ ] **Step 2: Write the failing offscreen seam test.** Mock `connectNative` and `runtime.onMessage`; importing `src/offscreen.ts` must connect to `com.interceptor.host`. A valid internal `native:forward` message returns literal `true`, posts the payload, and answers through `sendResponse`; malformed payloads and senders with `sender.tab` return an error without posting. Unrelated message types return `false`.
- [ ] **Step 3: Verify both test files are red.** Run `npx vitest run tests/native-router.test.ts tests/offscreen.test.ts`; expect missing-module/router behavior failures.
- [ ] **Step 4: Implement the router and offscreen entrypoint.** Store pending response callbacks by `request_id`, resolve only matching responses, and reject/clear pending requests on post failure or disconnect. Connect once at offscreen evaluation, register the native-message listener synchronously, use the shared payload guard and `sender.tab` rejection, and keep disconnect diagnostics without reconnecting. Load `/src/offscreen.ts` as a module from the HTML.
- [ ] **Step 5: Verify the offscreen slice.** Run the Step 3 command, `npm run typecheck`, and `npm run build`; expect PASS.
- [ ] **Step 6: Commit the router slice.** Run `git diff --check`, stage only Task 2 files, and commit `Add offscreen native message router`.

### Task 3: Background Action and Lazy Offscreen Lifecycle

**Files:**
- Create: `tests/background.test.ts`
- Modify: `src/background.ts`

**Interfaces:**
- Produces: `ensureOffscreenDocument(): Promise<void>` and `openInterceptor(tab: chrome.tabs.Tab): Promise<void>`.
- Consumes: `{type: "native", payload}` messages and Task 2's `isNativePayload` guard; emits `{type: "native:forward", payload}`.

- [ ] **Step 1: Write failing background tests.** Cover action listener registration, `sidePanel.open({windowId})` before offscreen creation, reuse of an existing offscreen context, two concurrent creations sharing one promise, valid native forwarding, invalid payloads, content-script sender rejection, unrelated messages returning `false`, and forwarding errors becoming error responses.
- [ ] **Step 2: Verify the background test is red.** Run `npx vitest run tests/background.test.ts`; expect missing export/listener failures.
- [ ] **Step 3: Implement the background entrypoint.** Register action and message listeners synchronously. Use `runtime.getContexts()` with `OFFSCREEN_DOCUMENT` and the absolute offscreen URL, a shared creation promise, `reasons: ["WORKERS"]`, and the native-routing justification. For `native` messages, validate sender/payload, ensure the document, forward through `runtime.sendMessage`, and use `sendResponse` with literal `true` for Chrome 116 compatibility.
- [ ] **Step 4: Verify the background slice.** Run `npx vitest run tests/background.test.ts`, then `npm test`, `npm run typecheck`, and `npm run build`; expect PASS.
- [ ] **Step 5: Commit the lifecycle slice.** Run `git diff --check`, stage only Task 3 files, and commit `Add side panel and offscreen lifecycle`.

### Task 4: Dexie Schema and Database Opening

**Files:**
- Create: `src/indexeddb.ts`, `tests/indexeddb.test.ts`

**Interfaces:**
- Produces: `db` with `captures`, `rules`, and `settings` tables whose keys are `++id`; `openDatabase(): Promise<void>`.
- Consumes: browser `indexedDB`, replaced by `fake-indexeddb` only in unit tests.

- [ ] **Step 1: Install the test seam and write the failing schema test.** Add development dependency `fake-indexeddb`, import `fake-indexeddb/auto` before the database module, call `openDatabase()`, assert all three object stores, and add one record per store to prove auto-incrementing numeric IDs.
- [ ] **Step 2: Verify the schema test is red.** Run `npx vitest run tests/indexeddb.test.ts`; expect `src/indexeddb.ts` to be missing.
- [ ] **Step 3: Implement the minimal Dexie module.** Create database `interceptor`, declare version 1 with `captures: "++id"`, `rules: "++id"`, and `settings: "++id"`, and make `openDatabase()` await `db.open()` without swallowing errors.
- [ ] **Step 4: Verify the database slice.** Run `npx vitest run tests/indexeddb.test.ts`, then `npm test` and `npm run typecheck`; expect PASS.
- [ ] **Step 5: Commit the schema slice.** Run `git diff --check`, stage only Task 4 files, and commit `Add extension IndexedDB schema`.

### Task 5: React Panel and Real Chromium Acceptance

**Files:**
- Create: `src/sidepanel.css`, `playwright.config.ts`, `tests/e2e/global-setup.ts`, `tests/e2e/extension.spec.ts`
- Modify: `src/sidepanel.tsx`, `sidepanel.html`, `package.json`, `package-lock.json`, `README.md`

**Interfaces:**
- Consumes: all prior entrypoints and `openDatabase()`.
- Produces: `npm run test:e2e`; three accessible tabs named `Captures`, `Rules`, and `Settings` with empty tabpanels.

- [ ] **Step 1: Add Playwright and write the failing Chromium smoke test.** Add `@playwright/test` and script `test:e2e`. Global setup builds `.tools/interceptor-host` with Go. A persistent profile under `.test-results/` receives `NativeMessagingHosts/com.interceptor.host.json` with the absolute host path and pinned origin; Chromium loads `dist/`. Assert service-worker load, `_execute_action` registration, keyboard-opened side-panel and offscreen contexts, all three IDB stores, tab switching, and a native `get_cookies` round trip whose response has request ID `smoke-1` (either native `cookies` or correlated `error` is valid).
- [ ] **Step 2: Verify the smoke test is red.** Build first, then run `CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`; expect failure because the accessible tabs and panel database opening are absent. If the browser cannot start, fix the test environment before changing product code.
- [ ] **Step 3: Implement the panel and documentation.** Render the three tab controls with React state, `role="tab"`, `aria-selected`, and an empty `tabpanel`; import Tailwind through `sidepanel.css`. Open the database from an effect and log failures. Mount from `sidepanel.html`. Document install/build/test commands, loading `dist/`, the pinned native origin, and the shortcut-collision limitation.
- [ ] **Step 4: Verify the browser slice.** Run `npm run build` and `CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`; expect PASS with no extension load or native connection errors.
- [ ] **Step 5: Run the complete regression suite.** Run `npm test`, `npm run typecheck`, `npm run build`, `go test -count=1 ./...`, `go vet ./...`, and `go build ./...`; expect every command to exit 0.
- [ ] **Step 6: Inspect and commit the final slice.** Run `git diff --check` and `git status --short`, inspect the complete diff for unrelated changes, stage only T-Ext files, and commit `Add React side panel and Chromium smoke test`.

## Completion

Push the current branch and open a pull request for issue #5. Do not start another ticket until that pull request is merged.
