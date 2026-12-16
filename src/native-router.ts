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

export function createNativeRouter(port: chrome.runtime.Port) {
  const pending = new Map<string, PendingRequest>();

  port.onMessage.addListener((message: unknown) => {
    if (typeof message !== "object" || message === null) return;
    const requestId = (message as Record<string, unknown>).request_id;
    if (typeof requestId !== "string") return;
    const request = pending.get(requestId);
    if (!request) return;
    pending.delete(requestId);
    request.resolve(message);
  });

  port.onDisconnect.addListener(() => {
    const error = new Error("Native messaging host disconnected");
    for (const request of pending.values()) request.reject(error);
    pending.clear();
  });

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
          port.postMessage(payload);
        } catch (error) {
          pending.delete(payload.request_id);
          reject(error);
        }
      });
    },
  };
}
