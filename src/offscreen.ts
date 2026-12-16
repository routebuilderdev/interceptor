import { isNativePayload } from "./native-router";

function requestId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as Record<string, unknown>).request_id;
  return typeof value === "string" && value.trim().length > 0 ? value : null;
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

  void chrome.runtime
    .sendMessage({ type: "native:host", payload })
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
