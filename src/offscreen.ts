import { createNativeRouter, isNativePayload } from "./native-router";

const port = chrome.runtime.connectNative("com.interceptor.host");
const router = createNativeRouter(port);

function requestId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as Record<string, unknown>).request_id;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    typeof message !== "object" ||
    message === null ||
    (message as Record<string, unknown>).type !== "native:forward"
  ) {
    return false;
  }

  const payload = (message as Record<string, unknown>).payload;
  if (sender.tab) {
    sendResponse({
      type: "error",
      request_id: requestId(payload),
      error: "Content script senders are not allowed",
    });
    return true;
  }
  if (!isNativePayload(payload)) {
    sendResponse({
      type: "error",
      request_id: requestId(payload),
      error: "Invalid native message payload",
    });
    return true;
  }

  void router
    .forward(payload)
    .then(sendResponse)
    .catch((error: unknown) => {
      sendResponse({
        type: "error",
        request_id: payload.request_id,
        error: errorMessage(error),
      });
    });
  return true;
});

port.onDisconnect.addListener(() => {
  console.info(
    "Native messaging port disconnected",
    chrome.runtime.lastError?.message ?? "",
  );
});
