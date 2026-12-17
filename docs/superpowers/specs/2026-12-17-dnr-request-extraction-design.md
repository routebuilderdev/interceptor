# T6a DNR Listener + Request Extraction Design

## Intent

Implement GitHub issue #7 with a Manifest V3 architecture that really supports the six requested rule types. Keep DNR for the actions it owns, observe requests with `webRequest`, and handle fetch/XHR mocks and delays in the page's MAIN world without attaching Chrome's debugger.

## Goals

- Add a rule from the side panel through a validated runtime-message seam.
- Register redirect, block, modify-headers, and map-local rules with `chrome.declarativeNetRequest.updateDynamicRules`.
- Apply mock and delay rules to both `fetch` and `XMLHttpRequest` through `@mswjs/interceptors` in the MAIN world.
- Emit structured request captures containing request ID, URL, method, headers, body, tab/frame IDs, initiator, resource type, timestamp, and rule-match metadata.
- Show the observed result of redirect and header modification, and the applied result of mocks and delays, in those capture events.
- Verify the sidepanel-to-background and browser-network behavior in real Chromium without external services.

## Non-goals and anti-goals

- No visual rules editor; T9 owns it. Tests invoke the sidepanel message seam directly.
- No IndexedDB capture writes, response assembly, cookies, or capture table; those belong to T6b/T6c/T6d/T7.
- No `chrome.debugger`, MITM proxy, third-party delay endpoint, or `declarativeNetRequestFeedback` dependency.
- No generic mock support for workers, navigations, static resources, WebSockets, or other non-fetch/XHR clients. A future optional CDP mode would own that expanded coverage.
- No observed response-header results in T6a. Response-header rules may be registered, but T6a proves observed request-header modifications only; response observation belongs to T6d.
- No native-host changes, settings UI, deletion/editing API, or unrelated refactors.
- Do not claim every wire header is visible: Chrome withholds some headers and some cached/service-worker traffic even with `extraHeaders`.

## Constraints

- Base the branch on merged `origin/main`; preserve the existing native messaging and offscreen behavior.
- Keep Chrome 116 as the minimum version. MAIN-world manifest content scripts and the required webRequest features are available at that baseline.
- Treat sidepanel rule messages and page capture messages as separate trust domains. Only the extension side panel may add registered DNR/storage rules. Content scripts may submit capture data but may never register rules or invoke native messaging.
- Window messages are unauthenticated: a page can forge or replay them and can alter its own JavaScript behavior, but cannot change DNR, stored rules, or native messaging. Acknowledgements are timing coordination, not proof of origin. All page-derived applied metadata is untrusted diagnostics marked `appliedRulesSource: "page"` and revalidated against the background's currently selected registered rules before use.
- Preserve request bodies and headers without assuming UTF-8. Provide readable text when possible and base64 for raw bytes.
- Every new non-trivial branch is tested at a Chrome/runtime, fetch/XHR, or storage seam rather than through implementation internals.

## Approaches

1. **DNR + webRequest + MAIN-world interception (chosen):** matches the current Requestly architecture, avoids the debugger banner, supports all six requested actions for API traffic, and keeps DNR rules in the browser's network stack. Its declared limit is fetch/XHR coverage for mock and non-network delay behavior.
2. **DNR + webRequest only:** smaller, but cannot implement arbitrary mocks or delays and cannot satisfy the literal six-action scope.
3. **CDP `Fetch` through `chrome.debugger`:** provides broad request/response fulfillment but introduces per-tab/session lifecycle, frame/worker correlation, a profile-wide debugging warning, and detachment when DevTools opens. It is inappropriate as the default product path.
4. **Native MITM proxy:** highest fidelity but requires proxy/certificate setup and a major native-host expansion outside this ticket.

The maintainer selected the Requestly-style hybrid on 2026-12-17. Using `@mswjs/interceptors/presets/browser` is the implementer's choice: it supplies one normalized Fetch API `Request`/`Response` seam for both fetch and XHR, avoiding a fragile hand-written XHR mock. It is not MSW's application service worker and does not require application instrumentation.

## Design

### Rule contract and registration

Add a shared `InterceptorRule` model with a positive integer `id`, optional positive `priority`, a condition, and one action. Keep the T6a condition deliberately small:

- `regexFilter`: a nonempty ASCII regular expression accepted by Chrome DNR.
- `requestMethods?`: nonempty DNR method list.
- `resourceTypes?`: nonempty DNR resource-type list.

The same condition is used for DNR registration and local capture/page matching. T9 can build its URL-pattern UI on this contract later. T6a does not attempt to emulate every DNR condition in JavaScript.

Actions are:

- `redirect`: an HTTP(S) destination URL, translated to a DNR `redirect` action.
- `mapLocal`: an HTTP loopback destination URL, also translated to DNR `redirect` but retained as a distinct user-level rule type.
- `block`: translated to DNR `block`.
- `modifyHeaders`: DNR request and/or response header operations, translated to DNR `modifyHeaders`.
- `mock`: body, optional status/status text, and response headers; stored for the page interceptor and never sent to DNR.
- `delay`: an integer from 0 through 5000 milliseconds, matching Requestly's browser-extension API-delay cap; stored for the page interceptor and never sent to DNR.

`rules:add` accepts exactly one rule from `sidepanel.html`. Validate the message and rule, including `isRegexSupported()` for the shared regex condition. Reject duplicate IDs instead of implementing edit/replace semantics. For DNR-backed actions, await `updateDynamicRules({ addRules: [rule] })`. Only after successful registration/store update is the rule visible to matchers and page scripts.

Store the high-level rule array in `chrome.storage.local` so custom rules and match metadata survive service-worker suspension and browser restarts alongside dynamic DNR rules. If storage fails after a DNR add, make a best-effort rollback of that new dynamic rule and return the error. No capture records are stored here.

Rule precedence is an explicit product choice, not a cross-tool standard: descending `priority`, then ascending `id`. DNR still applies its own native precedence for DNR-backed rules. The page engine selects at most one mock and one delay, applies the selected delay first, then the selected mock; multiple mocks or delays do not accumulate. A page mock short-circuits before the network, so matching DNR actions cannot run for that request. The synthetic capture records the matching DNR-backed rules as `matchedRules` but only the page-selected mock/delay rules as `appliedRules`. Requestly's page code instead uses `findLast()` for response rules and currently has an open first-delay-rule bug, so its selection behavior is not copied.

### Background request extraction

Register non-blocking `webRequest` listeners synchronously:

- `onBeforeRequest` with `requestBody` and `extraHeaders`: append a hop containing its URL, method, body, tab/frame IDs, initiator, resource type, and Chrome timestamp to the record for this `requestId`.
- `onSendHeaders` with `requestHeaders` and `extraHeaders`: attach the observable request headers after extension modifications to the current hop without emitting yet.
- `onBeforeRedirect`: record the redirect destination on the current hop and correlate the next hop by the same `requestId`. If the destination is a `data:` URL, emit and clean up immediately because Chrome guarantees this is the terminal webRequest event for that case.
- `onCompleted`: emit one terminal request capture for the entire redirect chain, then release its in-memory state. Do not add response fields owned by T6d.
- `onErrorOccurred`: emit one terminal capture for the entire chain, including blocked/failed requests, then release its in-memory state.

A redirect chain produces one capture record per Chrome `requestId`, with one full request `hops` entry per HTTP exchange rather than discarding intermediate requests. The top-level record keeps the original `url`, last observed `finalUrl`, and ordered `hops`; each hop retains its own URL, method, headers, body, timestamp, and redirect destination. Rule matches are the union across hops. This preserves enough information for T10 to expand each hop into the separate HAR entries required by HAR 1.2 while T6d can still deduplicate the containing capture by request ID.

Normalize form data and raw body parts at the event boundary. Raw bytes become base64; decodable UTF-8 also gets a text representation. Header binary values likewise remain representable. Keep only in-flight state and do not write IndexedDB.

Match observed requests against the stored rule registry using the shared regex/method/resource-type condition. Capture metadata distinguishes:

- `matchedRules`: local rule conditions that match the observed request. This is Requestly-style metadata, not a claim about conflicts with other extensions.
- `appliedRules`: page-reported rule application, restricted to the currently selected registered mock/delay IDs and always accompanied by `appliedRulesSource: "page"` when nonempty. It is diagnostic metadata, never proof for a privileged decision.
- `finalUrl` or modified final headers where Chrome exposes the observed result.

Broadcast completed request objects as `capture:request` runtime messages for extension pages. No listener is required; absence of a sidepanel receiver is not an error.

### MAIN-world mock/delay path

Register two content scripts for HTTP(S), all frames, at `document_start`:

1. An ISOLATED bridge reads rule storage, forwards only mock/delay rules to the MAIN world, updates them on `chrome.storage.onChanged`, and relays page capture messages to the background.
2. A MAIN-world entry applies `@mswjs/interceptors` with its browser preset (`FetchInterceptor` + `XMLHttpRequestInterceptor`). The bridge uses namespaced window messages that are not trusted or authenticated; they cannot add registered DNR/storage rules or reach native messaging.

On each intercepted request, the MAIN entry uses the same condition matcher with `xmlhttprequest` as the resource type and `location.origin` as initiator. It applies the selected delay before continuing or mocking. Before a delay-only request continues, MAIN sends a small application notification containing a unique notification ID, URL, method, initiator, timestamp, and the selected rule IDs; it does not emit a second capture.

MAIN awaits the bridge/background acknowledgement before allowing the real request to continue, eliminating the otherwise likely race between `window.postMessage` and `webRequest`. The background records the application synchronously and answers with the same notification ID. MAIN rechecks abortion after the acknowledgement and fails open after a 250 ms acknowledgement timeout, in which case the request proceeds without claiming an applied delay. Timeout, acknowledgement failure, or post-notification abortion sends a cancellation with the same notification ID; the background removes only the matching tab/frame application so a late acknowledgement or identical retry cannot inherit stale delay/body metadata.

The background keeps short-lived FIFO pending-application queues keyed by tab/frame/method/URL. The next matching `onBeforeRequest` associates the notification with Chrome's `requestId`, so the terminal webRequest capture records the page-reported delay in `appliedRules` without duplicate captures. Entries expire after 30 seconds (six times the maximum delay) and are also purged during later event handling, preventing a cancelled page request from annotating an unrelated later request. This is best-effort correlation, not a shared browser request ID: identical concurrent requests use FIFO order and normally share the same selected rules, but no cross-context correlation mechanism can prove one-to-one identity under every rule-change/timing race.

For a mock, MAIN returns a `Response` with the configured body/status/headers and emits a synthetic request capture because the request may never reach `webRequest`. Synthetic page messages contain the normalized request URL, method, headers, readable body when available, initiator, timestamp, and applied mock/delay IDs. The background fills `tabId` and `frameId` from `sender.tab`/`sender.frameId`, assigns a page-scoped request ID, recomputes `matchedRules` from its full registry (MAIN has only custom rules), and rebroadcasts the capture. Rule-registration messages still reject every content-script sender.

The interceptor checks `request.signal.aborted` after every asynchronous body/delay step and before emitting notifications or calling `respondWith`. MSW's current request pipeline races asynchronous listeners against request abortion and errors a still-pending request instead of passing it through; the post-await checks prevent late listener work when the abort wins. Tests cover aborting fetch and XHR during a delay, with no subsequent server hit and no unhandled controller error.

The interceptor fails open on unexpected matching/body errors so an extension fault does not break the page's request. Rule validation happens before storage; no arbitrary page-provided JavaScript is evaluated.

### File boundaries

- `src/rules.ts`: rule types, validation/translation, shared condition matching, and storage-backed add/read operations.
- `src/capture-types.ts`: shared capture/header/body and page-message contracts with no Chrome runtime side effects.
- `src/request-capture.ts`: webRequest listener registration, request correlation, normalization, and capture emission.
- `src/page-interceptor.ts`: MSW browser interceptor setup and mock/delay behavior without entrypoint side effects.
- `src/page-main.ts`: MAIN-world entrypoint connecting interceptor events to the namespaced window bridge.
- `src/content-bridge.ts`: storage-to-MAIN rule updates and page-to-background capture relay.
- `src/background.ts`: synchronous listener composition and trusted runtime-message routing only.
- `manifest.json`: add `webRequest` and the two content-script entries; retain existing permissions and host access.
- Tests remain in `tests/`; no production UI is added to `src/sidepanel.tsx`.

## Verification

Use red-green slices:

1. Rule contract: failing tests for each action translation, invalid input (including delays over 5000 ms), duplicate IDs, storage failure rollback, condition matching, and priority/id tie-breaking; implement the minimum and run the single file.
2. Request extraction: failing fake-webRequest seam tests for full fields, form/raw bodies, final modified request headers, one terminal capture with full per-hop data across redirects, terminal `data:` redirects, blocked-request emission, delay-application correlation/expiry, and cleanup; implement and run the single file.
3. Background routing: failing tests proving only sidepanel senders can add rules and content-script captures cannot invoke privileged routes; implement while preserving all native tests.
4. Page interception: failing fetch-seam tests for mock status/body/headers, delayed continuation, mock+delay precedence, acknowledged application notification before network, acknowledgement-timeout fail-open, applied-rule capture, and abort during delay without a later network request or controller error. Cover XHR and XHR abortion in Chromium rather than adding a DOM simulator.
5. Browser acceptance: extend the existing Playwright fixture with a loopback HTTP server. From the real side panel, add redirect, modify-request-header, mock, delay, block, and map-local rules. Verify DNR registration, redirect/header/mock results, fetch and XHR mocks, delayed timing, one capture with all hops per redirect chain, and full capture fields. Assert no external network is needed and no browser errors occur.

Finish with `npm test`, `npm run typecheck`, `npm run build`, `go test -count=1 ./...`, `go vet ./...`, `go build ./...`, and the real Chromium Playwright suite. Inspect `git diff --check` and the final diff before committing and pushing.

## Builder choices and known limits

- The builder review's precedence, redirect-chain, response-header, and delay-correlation questions are settled above as implementation choices: one highest-priority mock plus one delay, one capture with full per-hop data per request ID, request-header observation only in T6a, and best-effort FIFO delay notifications with 30-second expiry.
- Follow-up source review added the 5000 ms delay cap, abort-aware waits, terminal `data:` redirect handling, and HAR-compatible per-hop preservation. Requestly's current first-delay-rule and abort bugs are explicitly not copied.
- Exact dependency versions come from the npm lockfile when `@mswjs/interceptors` is installed.
- Initial page-rule synchronization is asynchronous; scripts pass through until their first storage snapshot arrives. Browser tests wait for the bridge-ready signal before exercising mocks. Eliminating the theoretical first-request race is deferred unless acceptance exposes it.
- A mock served wholly in the page has no real network response or webRequest event; its synthetic capture is the intended T6a evidence, not a claim that a server was contacted.
- DNR-backed match metadata is produced by our matcher because production Chrome exposes exact DNR match events only to unpacked extensions with feedback permission. Tests assert observed redirect/header results alongside that metadata.
