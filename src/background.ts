import { isNativePayload } from "./native-router";

const OFFSCREEN_PATH = "offscreen.html";
let creating: Promise<void> | undefined;

export async function ensureOffscreenDocument(): Promise<void> {
  const offscreenUrl = chrome.runtime.getURL(OFFSCREEN_PATH);
  const contexts = await chrome.runtime.getContexts({
    contextTypes: ["OFFSCREEN_DOCUMENT"],
    documentUrls: [offscreenUrl],
  });
  if (contexts.length > 0) return;

  if (!creating) {
    creating = chrome.offscreen.createDocument({
      url: OFFSCREEN_PATH,
      reasons: ["WORKERS"],
      justification: "Maintain the native messaging port and route native host messages.",
    });
  }

  try {
    await creating;
  } finally {
    creating = undefined;
  }
}

export async function openInterceptor(tab: chrome.tabs.Tab): Promise<void> {
  await chrome.sidePanel.open({ windowId: tab.windowId });
  await ensureOffscreenDocument();
}

function requestId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as Record<string, unknown>).request_id;
  return typeof value === "string" && value.length > 0 ? value : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

chrome.action.onClicked.addListener(openInterceptor);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (
    typeof message !== "object" ||
    message === null ||
    (message as Record<string, unknown>).type !== "native"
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

  void ensureOffscreenDocument()
    .then(() =>
      chrome.runtime.sendMessage({ type: "native:forward", payload }),
    )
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
