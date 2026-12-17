import { createNativeRouter, isNativePayload } from "./native-router";
import { createRuleService } from "./rules";
import { createRequestCapture } from "./request-capture";
import type { PageApplication, PageCapture } from "./capture-types";

const OFFSCREEN_PATH = "offscreen.html";
let creating: Promise<void> | undefined;
let nativeRouter: ReturnType<typeof createNativeRouter> | undefined;

function ensureNativeRouter() {
  if (!nativeRouter) {
    nativeRouter = createNativeRouter(() =>
      chrome.runtime.connectNative("com.interceptor.host"),
    );
  }
  return nativeRouter;
}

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
      justification: "Route native host messages between extension contexts.",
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
  ensureNativeRouter();
}

function requestId(payload: unknown): string | null {
  if (typeof payload !== "object" || payload === null) return null;
  const value = (payload as Record<string, unknown>).request_id;
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function hasRuleSummaries(value: unknown): boolean {
  return (
    Array.isArray(value) &&
    value.every(
      (rule) =>
        isRecord(rule) &&
        typeof rule.id === "number" &&
        typeof rule.type === "string",
    )
  );
}

function isPageCapture(value: unknown): value is PageCapture {
  return (
    isRecord(value) &&
    typeof value.url === "string" &&
    typeof value.method === "string" &&
    Array.isArray(value.headers) &&
    typeof value.initiator === "string" &&
    typeof value.resourceType === "string" &&
    typeof value.timestamp === "number" &&
    hasRuleSummaries(value.appliedRules)
  );
}

function isPageApplication(value: unknown): value is PageApplication {
  return (
    isRecord(value) &&
    typeof value.notificationId === "string" &&
    typeof value.url === "string" &&
    typeof value.method === "string" &&
    typeof value.initiator === "string" &&
    typeof value.timestamp === "number" &&
    hasRuleSummaries(value.appliedRules)
  );
}

const ruleService = createRuleService({
  storage: chrome.storage.local,
  dnr: chrome.declarativeNetRequest,
});
const requestCapture = createRequestCapture({
  getRules: ruleService.getRules,
  emit: async (capture) => {
    try {
      await chrome.runtime.sendMessage({ type: "capture:request", capture });
    } catch {
      // Capture listeners are optional.
    }
  },
});

chrome.webRequest.onBeforeRequest.addListener(
  (details) => {
    requestCapture.onBeforeRequest(details);
    return undefined;
  },
  { urls: ["<all_urls>"] },
  ["requestBody", "extraHeaders"],
);
chrome.webRequest.onSendHeaders.addListener(
  requestCapture.onSendHeaders,
  { urls: ["<all_urls>"] },
  ["requestHeaders", "extraHeaders"],
);
chrome.webRequest.onBeforeRedirect.addListener((details) => {
  void requestCapture.onBeforeRedirect(details);
}, { urls: ["<all_urls>"] });
chrome.webRequest.onCompleted.addListener((details) => {
  void requestCapture.onCompleted(details);
}, { urls: ["<all_urls>"] });
chrome.webRequest.onErrorOccurred.addListener((details) => {
  void requestCapture.onErrorOccurred(details);
}, { urls: ["<all_urls>"] });

chrome.action.onClicked.addListener(openInterceptor);
chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  if (typeof message !== "object" || message === null) return false;
  const messageType = (message as Record<string, unknown>).type;

  if (messageType === "rules:add") {
    if (
      sender.tab ||
      sender.url !== chrome.runtime.getURL("sidepanel.html")
    ) {
      sendResponse({
        type: "error",
        error: "Only the side panel may add rules",
      });
      return true;
    }
    const rule = (message as Record<string, unknown>).rule;
    void ruleService
      .addRule(rule)
      .then((added) => sendResponse({ type: "rule", rule: added }))
      .catch((error: unknown) => {
        sendResponse({ type: "error", error: errorMessage(error) });
      });
    return true;
  }

  if (messageType === "capture:page-application") {
    const application = (message as Record<string, unknown>).application;
    if (
      typeof sender.tab?.id !== "number" ||
      !isPageApplication(application)
    ) {
      return false;
    }
    requestCapture.onPageApplication(application, {
      tabId: sender.tab.id,
      frameId: sender.frameId ?? 0,
    });
    sendResponse({ type: "ack", notificationId: application.notificationId });
    return false;
  }

  if (messageType === "capture:page-application-cancel") {
    const notificationId = (message as Record<string, unknown>).notificationId;
    if (
      typeof sender.tab?.id !== "number" ||
      typeof notificationId !== "string"
    ) {
      return false;
    }
    requestCapture.onPageApplicationCancel(notificationId, {
      tabId: sender.tab.id,
      frameId: sender.frameId ?? 0,
    });
    sendResponse({ type: "ack", notificationId, cancelled: true });
    return false;
  }

  if (messageType === "capture:page") {
    const capture = (message as Record<string, unknown>).capture;
    if (typeof sender.tab?.id !== "number" || !isPageCapture(capture)) {
      return false;
    }
    void requestCapture.onPageCapture(capture, {
      tabId: sender.tab.id,
      frameId: sender.frameId ?? 0,
    });
    return false;
  }

  if (messageType !== "native" && messageType !== "native:host") return false;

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

  const request =
    messageType === "native:host"
      ? ensureNativeRouter().forward(payload)
      : ensureOffscreenDocument().then(() => {
          ensureNativeRouter();
          return chrome.runtime.sendMessage({
            type: "native:forward",
            payload,
          });
        });

  void request.then(sendResponse).catch((error: unknown) => {
    sendResponse({
      type: "error",
      request_id: payload.request_id,
      error: errorMessage(error),
    });
  });
  return true;
});
