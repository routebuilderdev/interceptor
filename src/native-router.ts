export interface NativePayload {
  type: string;
  request_id: string;
  [key: string]: unknown;
}

export function isNativePayload(value: unknown): value is NativePayload {
  if (typeof value !== "object" || value === null) return false;
  const payload = value as Record<string, unknown>;
  return (
    typeof payload.type === "string" &&
    payload.type.trim().length > 0 &&
    typeof payload.request_id === "string" &&
    payload.request_id.trim().length > 0
  );
}

interface PendingRequest {
  resolve: (value: unknown) => void;
  reject: (reason: unknown) => void;
}

const RECONNECT_DELAYS_MS = [200, 1000, 3000, 5000] as const;
const STABLE_RESET_MS = 1000;

export function createNativeRouter(connect: () => chrome.runtime.Port) {
  const pending = new Map<string, PendingRequest>();
  let port: chrome.runtime.Port | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  let stableTimer: ReturnType<typeof setTimeout> | undefined;
  let reconnectAttempt = 0;
  let connectionAttemptFailed = false;

  function scheduleReconnect() {
    if (reconnectTimer) return;
    const delay =
      RECONNECT_DELAYS_MS[
        Math.min(reconnectAttempt, RECONNECT_DELAYS_MS.length - 1)
      ];
    reconnectAttempt += 1;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = undefined;
      connectionAttemptFailed = false;
      connectPort();
    }, delay);
  }

  function connectPort() {
    let nextPort: chrome.runtime.Port;
    try {
      nextPort = connect();
    } catch {
      connectionAttemptFailed = true;
      scheduleReconnect();
      return;
    }
    connectionAttemptFailed = false;
    port = nextPort;
    if (stableTimer) clearTimeout(stableTimer);
    stableTimer = setTimeout(() => {
      if (port === nextPort) reconnectAttempt = 0;
      stableTimer = undefined;
    }, STABLE_RESET_MS);

    nextPort.onMessage.addListener((message: unknown) => {
      if (port !== nextPort) return;
      if (typeof message !== "object" || message === null) return;
      const requestId = (message as Record<string, unknown>).request_id;
      if (typeof requestId !== "string") return;
      const request = pending.get(requestId);
      if (!request) return;
      pending.delete(requestId);
      request.resolve(message);
    });

    nextPort.onDisconnect.addListener(() => {
      // Consume lastError in its callback scope, including on stale ports.
      void chrome.runtime.lastError;
      if (port !== nextPort) return;
      if (stableTimer) clearTimeout(stableTimer);
      stableTimer = undefined;
      port = undefined;
      connectionAttemptFailed = false;
      const error = new Error("Native messaging host disconnected");
      for (const request of pending.values()) request.reject(error);
      pending.clear();
      scheduleReconnect();
    });
  }

  connectPort();

  return {
    forward(payload: NativePayload): Promise<unknown> {
      if (pending.has(payload.request_id)) {
        return Promise.reject(
          new Error(`Native request ${payload.request_id} is already pending`),
        );
      }

      return new Promise((resolve, reject) => {
        pending.set(payload.request_id, { resolve, reject });
        try {
          if (!port) {
            if (connectionAttemptFailed) {
              throw new Error("Native messaging host disconnected");
            }
            if (reconnectTimer) {
              clearTimeout(reconnectTimer);
              reconnectTimer = undefined;
            }
            connectPort();
          }
          if (!port) throw new Error("Native messaging host disconnected");
          port.postMessage(payload);
        } catch (error) {
          pending.delete(payload.request_id);
          reject(error);
        }
      });
    },
  };
}
