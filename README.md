# Interceptor Native Host

T0 skeleton for the `com.interceptor.host` Chrome native messaging host. It provides the CLI, manifest generator, and length-prefixed JSON codec. Cookie database access (T1), OS keyring decryption (T2), and the persistent stdio server/cache (T3a) are not implemented yet.

## Build

Go 1.27 or newer is required; T0 uses only the standard library.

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
- `--cookies` currently prints an empty JSON array (`[]`); T1 will replace this stub with real cookie results.
- `--test-decrypt` currently exits non-zero and prints `{"error":"cookie decryption not implemented (T2)"}`.
- Missing, empty, or conflicting action flags print usage to stderr and exit with status 2.

The manifest's `allowed_origins` intentionally contains `chrome-extension://EXTENSION_ID/`. Replace `EXTENSION_ID` in `manifest.template.json` when T-Ext supplies the real Chrome extension ID, then rebuild and regenerate the manifest. Regenerate it after moving the executable as well, because `path` is absolute.

## Native messaging protocol

`protocol.go` provides `readMessage` and `writeMessage` for UTF-8 JSON preceded by a four-byte unsigned length in native byte order. Incoming messages are limited to 64 MiB and outgoing messages to 1 MiB, matching Chrome's limits. Truncated, malformed, oversized, and short-write cases return errors.

The request envelope contains `type`, `url`, and `request_id`; the response envelope contains `type`, `request_id`, `cookies`, and `error`. The stdio request loop, handshake, and cache belong to T3a and are intentionally absent from T0.
