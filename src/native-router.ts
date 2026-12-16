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

export function createNativeRouter(connect: () => chrome.runtime.Port) {
  const pending = new Map<string, PendingRequest>();
  let port: chrome.runtime.Port | undefined;
  let reconnectTimer: ReturnType<typeof setTimeout> | undefined;

  function connectPort() {
    const nextPort = connect();
    port = nextPort;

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
      if (port !== nextPort) return;
      port = undefined;
      const error = new Error("Native messaging host disconnected");
      for (const request of pending.values()) request.reject(error);
      pending.clear();
      if (!reconnectTimer) {
        reconnectTimer = setTimeout(() => {
          reconnectTimer = undefined;
          connectPort();
        }, 200);
      }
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
