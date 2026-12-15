# T-Ext Extension Scaffold Design

## Intent

Add the smallest loadable Manifest V3 extension that opens an empty React side panel, maintains a native-messaging connection through an offscreen routing bridge and background-owned port, and opens a Dexie database. This supplies the seams needed by the later capture, rules, and native-port tickets without implementing those tickets.

## Goals

- Run `npm run build` at the repository root and produce a Chrome-loadable `dist/` extension.
- Open `sidepanel.html` from both the toolbar action and the suggested `Ctrl+Shift+I` shortcut.
- Create at most one offscreen document and connect the background to `com.interceptor.host` lazily.
- Route native requests and correlated responses between extension pages, the offscreen bridge, and the background native port.
- Open a Dexie database with auto-incrementing `captures`, `rules`, and `settings` stores.
- Verify behavior with Vitest seam tests and a real Chromium smoke test.

## Non-goals and anti-goals

- No reconnect/backoff policy; T4 owns persistent-port recovery.
- No DNR rules, capture writes, capture queries, rules editor, or populated panel content.
- No background startup connection or unrelated framework/abstraction layer.
- Do not rewrite or re-add `AGENTS.md` to version control.

## Constraints

- Keep the existing Go host and add the Node build at the repository root.
- Include every requested permission plus `nativeMessaging`, which `connectNative` requires.
- Keep extension and test-generated files inside the repository; ignore dependencies, builds, and browser profiles.
- Chrome may decline a suggested shortcut when it conflicts with another binding; the manifest must still declare `Ctrl+Shift+I`, and the smoke test must report registration failure rather than hide it.

## Approaches

1. **Vite + CRXJS (chosen):** preserves an explicit manifest and the requested filenames while handling MV3 service-worker and HTML bundling. Tailwind uses its Vite plugin.
2. **WXT:** useful convention-based tooling, but a larger framework and generated manifest are unnecessary for this ticket.
3. **Raw Vite:** avoids the extension plugin but requires custom manifest, worker, HTML, and output-path plumbing.

The maintainer approved Vite + CRXJS, lazy offscreen/native startup, Vitest seam tests, and a real Chromium smoke test on 2026-12-15.

## Design

### Build and manifest

Use TypeScript, Vite, `@crxjs/vite-plugin`, React, Tailwind, and Dexie with a committed npm lockfile. `manifest.json` declares the requested permissions and host permissions, `nativeMessaging`, `background.service_worker`, `action`, `side_panel.default_path`, and `_execute_action` with `Ctrl+Shift+I`. The minimum Chrome version is 116 for `sidePanel.open()` and `runtime.getContexts()`.

CRXJS discovers the side-panel HTML from the manifest. `offscreen.html` is an explicit Vite HTML input because it is intentionally not a manifest-declared page.

A committed public manifest `key` pins the unpacked development extension ID. The native host template and its existing Go test use the corresponding origin instead of `EXTENSION_ID`; only the public key is committed.

### Background and side panel

Chrome's reserved `_execute_action` command invokes the same action path as the toolbar icon. The action listener opens the current window's side panel first, preserving the user gesture, then ensures the offscreen document exists. Native requests also ensure it exists before forwarding.

A small shared offscreen setup function uses `runtime.getContexts()` and a shared creation promise to prevent duplicate documents. The offscreen reason is `WORKERS`, with a justification describing native-message routing; Chrome has no native-messaging-specific offscreen reason.

The React/Tailwind shell has accessible Captures, Rules, and Settings tab controls with empty states. Opening the panel also opens the Dexie database.

### Native routing

Extension pages send `{type: "native", payload}` to the background. The background creates the offscreen document if needed and sends a distinct `{type: "native:forward", payload}` message, preventing double handling when multiple contexts receive the original message.

The offscreen document validates `native:forward` messages and relays them to the background as `native:host`. The background owns the native port because Chromium 156 and Chrome for Testing 160 both throw `chrome.runtime.connectNative is not a function` in offscreen documents. A shared pending-request map correlates native responses by `request_id`. Listeners return literal `true` for asynchronous responses, and invalid or disconnected requests receive an error response. The port starts lazily from the action or a native request; reconnect behavior is deferred to T4.

This amendment preserves the handoff's offscreen message-routing role while moving only the unsupported native API call. It cannot literally satisfy offscreen `connectNative` on the tested browser versions.

### IndexedDB

`indexeddb.ts` exports a Dexie database using version 1 and `++id` primary keys for `captures`, `rules`, and `settings`. Full record types and query indexes remain with their owning tickets.

### Verification

Vitest covers the manifest contract, action/offscreen creation behavior, native request/response routing and errors, and real Dexie schema behavior using `fake-indexeddb` at the IndexedDB seam.

A Playwright Chromium smoke test loads `dist/` in a persistent profile inside the repository. It writes the native-host manifest into that test profile, using the pinned extension origin and locally built Go host, then checks service-worker load, command registration, side-panel/offscreen creation, the IndexedDB stores, and a correlated native-host round trip. Run the existing Go build, vet, and test commands to catch host-template regressions.

## Builder choices

Exact dependency versions come from the npm lockfile. Empty-state copy and incidental diagnostics remain implementation choices as long as they do not add features. If Chromium does not register `Ctrl+Shift+I` because of a binding collision, report that environment limitation separately from the manifest and action-handler verification.
