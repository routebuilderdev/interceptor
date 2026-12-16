# Interceptor

Interceptor combines a Manifest V3 extension with the `com.interceptor.host` native messaging host. The host provides a persistent stdio server with a 30-second cookie cache, CLI cookie reads, Chrome cookie decryption, a manifest generator, and a length-prefixed JSON codec.

## Extension

Install and build the extension from the repository root:

```sh
npm install
npm run build
```

Open `chrome://extensions`, enable Developer mode, choose **Load unpacked**, and select `dist/`. The toolbar action opens the side panel. `manifest.json` suggests `Ctrl+Shift+I` for the same action, but Chromium reserves that combination for developer tools on some versions; if the shortcut is blank in `chrome://extensions/shortcuts`, assign an available combination there.

The background service worker owns the native port because Chromium does not expose `chrome.runtime.connectNative` in offscreen documents (verified on Chromium 156 and Chrome for Testing 160). The offscreen document remains the routing bridge: extension pages send `native` to the background, the background sends `native:forward` to the offscreen document, and the document sends `native:host` to the background-owned port.

Run unit and type checks with:

```sh
npm test
npm run typecheck
```

The Chromium smoke test requires Linux, a display, `xdotool`, and Playwright Chromium. It registers the host only inside its disposable profile, checks the actual side-panel and offscreen contexts, exercises tabs and IndexedDB, and verifies a correlated native-host response. When `Ctrl+Shift+I` is unavailable, it uses a profile-local `Ctrl+Shift+Y` user binding and records the collision.

```sh
PLAYWRIGHT_BROWSERS_PATH=0 npx playwright install chromium
PLAYWRIGHT_BROWSERS_PATH=0 npm run test:e2e
```

To use system Chromium instead, run `CHROMIUM_PATH=/usr/bin/chromium npm run test:e2e`.

## Native host build

Go 1.27 or newer is required.

```sh
go build
go test ./...
```

The module is named `host`, so plain `go build` produces `host` on Linux/macOS and `host.exe` on Windows.

```sh
make build
make test
make cross-build
```

`make cross-build` runs the required Windows/AMD64, macOS/ARM64, and Linux/AMD64 builds in that order; the final `host` is the Linux binary.

## CLI

```sh
./host --manifest > com.interceptor.host.json
./host --cookies "https://github.com"
./host --test-decrypt github.com
```

- `--manifest` writes the native messaging manifest to stdout, using the current executable's absolute path.
- `--cookies` prints the matching Chrome cookies as a JSON array.
- `--test-decrypt` prints matching cookies after the same OS-keyring decryption path used by the server; decryption failures fall back to base64 ciphertext.
- Empty or conflicting action flags print usage to stderr and exit with status 2. Running without an action starts the stdio server instead.

The extension's development ID is `ibfejfpflmmkmhlejmlahfdmkmlapdem`, pinned by the public `key` in `manifest.json`. The host manifest's `allowed_origins` contains the matching `chrome-extension://ibfejfpflmmkmhlejmlahfdmkmlapdem/` origin. Regenerate the host manifest after moving the executable because `path` is absolute.

## Native messaging protocol

Chrome launches the host without an action flag and keeps it alive for a `runtime.connectNative` port. The host accepts Chrome's leading `chrome-extension://...` origin argument and Windows's optional `--parent-window=<handle>` argument. It sends no startup message: the extension's first framed request begins the exchange. Diagnostics go to stderr, never stdout.

`protocol.go` provides `readMessage` and `writeMessage` for UTF-8 JSON preceded by a four-byte unsigned length in native byte order. Incoming messages are limited to 64 MiB and outgoing messages to 1 MiB, matching Chrome's limits. Truncated, malformed, oversized, and short-write cases return errors.

Requests use `{"type":"get_cookies","url":"https://github.com","request_id":"req-1"}`. Successful responses use `{"type":"cookies","request_id":"req-1","cookies":[...]}`; failures use a correlated `error` response. Every cookie includes `name`, `value`, `domain`, `path`, `expires`, `secure`, `httpOnly`, `sameSite`, and `partitionKey`. The partition key is an object with `topLevelSite` and `hasCrossSiteAncestor`, or `null` for an unpartitioned cookie.

Successful cookie reads are cached by exact URL for 30 seconds. Requests are handled concurrently, response frames are serialized to keep stdout valid, and closing stdin drains in-flight handlers before shutdown.
