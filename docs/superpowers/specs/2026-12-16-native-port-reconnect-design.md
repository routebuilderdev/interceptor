# T4 Native Port Reconnect Design

## Intent

Satisfy issue #6's persistence, recovery, routing, and concurrency goals using the native-messaging architecture Chromium supports. The service worker keeps ownership of the native port; the existing offscreen message bridge remains unchanged.

## Goals

- Keep one native-messaging port alive through at least 10 minutes of idle time.
- Reconnect after `Port.onDisconnect` without creating duplicate connections or host processes.
- Preserve `{type: "native", payload}` requests and correlated responses through the existing extension message path.
- Resolve multiple concurrent responses by `request_id`, including responses received out of order.
- Fail disconnected in-flight requests instead of leaving promises pending.

## Non-goals

- Do not call `chrome.runtime.connectNative()` in the offscreen document.
- Do not remove or redesign the existing offscreen relay, side panel, database, or Go host.
- Do not automatically replay in-flight requests after disconnect; the host may already have consumed them.
- Do not add a new transport, keepalive heartbeat, reconnect alarm, or permanent 10-minute CI test. This extension is request-driven; a later host-initiated always-on requirement would need a separate lifecycle review.

## Constraints

Chromium's current `_api_features.json` exposes `runtime.connectNative` only to `privileged_extension` contexts, unlike ordinary runtime messaging methods that explicitly include `offscreen_extension`. Chromium's offscreen browser test likewise omits `connectNative` from the available runtime methods. Moving the port into `offscreen.ts` would therefore break the real browser path.

Chrome's service-worker lifecycle documentation states that a native-messaging connection keeps the worker alive on Chrome 105+, and recommends reconnecting from `onDisconnect`. Interceptor's minimum Chrome version is 116.

Sources:

- https://chromium.googlesource.com/chromium/src/+/main/extensions/common/api/_api_features.json
- https://chromium.googlesource.com/chromium/src/+/main/chrome/browser/extensions/offscreen_document_browsertest.cc
- https://developer.chrome.com/docs/extensions/develop/concepts/service-workers/lifecycle
- https://developer.chrome.com/docs/extensions/develop/concepts/native-messaging
- https://docs.aws.amazon.com/prescriptive-guidance/latest/cloud-design-patterns/retry-backoff.html
- https://github.com/ekroon/tabctl/commit/2e2437a2e45eb353343ea37e4ed72e6ee57537ae
- https://github.com/superduck-ai/superduck/pull/241

## Approaches

1. **Background-owned persistent port (chosen):** Keep the port at the existing privileged extension boundary and add connection recovery to the shared native router. This is supported, preserves the working browser smoke test, and has the smallest scope.
2. **Offscreen-owned port (rejected):** Matches the original issue wording literally, but Chromium does not expose `connectNative` to offscreen documents.
3. **Per-request `sendNativeMessage` (rejected):** Starts a native host process per message and provides neither a persistent port nor the required connection semantics.

## Design

The shared native connection manager owns the current port, its listeners, the pending-request map, and reconnect scheduling. The background entrypoint continues to create it lazily and route `native:host` payloads through it. The offscreen document continues to relay `native:forward` messages without owning native state.

On disconnect, the manager reads `chrome.runtime.lastError` for diagnostics, rejects and clears every pending request, discards the stale port, and schedules one reconnect. Repeated connection failures use capped exponential backoff. Manual and scheduled attempts share one connection path and preserve backoff progress, so concurrent callers cannot create duplicate ports or accidentally restart the shortest delay. The first caller needing a port may cancel a pending timer and make one immediate attempt; subsequent callers share that attempt. A port that remains connected for a short stability interval resets the delay, because `connectNative` returns a virtual port before the browser has confirmed host startup and this protocol has no handshake response. Port identity checks prevent callbacks from an old port from tearing down its replacement.

Short reconnect timers are sufficient for the request-driven lifecycle: Chrome keeps the worker alive while the native port is healthy, and a later native request wakes a restarted worker and recreates the lazy manager. Chrome alarms are only needed if a future requirement says the host must reconnect without any extension event after the worker itself disappears.

Each forwarded request retains its `request_id` entry until its matching response, a post failure, or a disconnect. Duplicate pending IDs remain rejected. Disconnected requests return errors through the existing background response path and are not silently resent.

## Verification

- Keep the existing concurrent-response, duplicate-ID, unknown-ID, post-failure, and disconnect tests.
- Add seam tests for reconnect after disconnect, concurrent manual and scheduled attempts, single-flight timers, preserved and capped backoff, stable-connection reset, requests after reconnect, and stale-port callbacks.
- Run the existing real Chromium native round trip and add disconnect/reconnect and worker-restart/request-recovery browser checks.
- Perform a separately invoked 10-minute idle browser soak so routine CI does not gain a 10-minute test.
- Finish with the complete extension and Go test, typecheck, build, and vet commands.

The issue #6 wording deviation will be documented in the T4 pull request: persistence and message routing are satisfied with a background-owned port because offscreen native connections are unsupported by Chromium.
