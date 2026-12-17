import type { InterceptorRule } from "./rules";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function postToMain(message: Record<string, unknown>): void {
  window.postMessage(message, window.location.href);
}

function postPageRules(value: unknown): void {
  if (!Array.isArray(value)) return;
  const rules = value.filter(
    (rule): rule is InterceptorRule =>
      isRecord(rule) &&
      isRecord(rule.action) &&
      (rule.action.type === "mock" || rule.action.type === "delay"),
  );
  postToMain({ type: "interceptor:rules", rules });
}

export function installContentBridge(): void {
  void chrome.storage.local.get("rules").then((result) => {
    postPageRules(result.rules);
  });
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName === "local" && changes.rules) {
      postPageRules(changes.rules.newValue);
    }
  });

  window.addEventListener("message", (event) => {
    if (event.source !== window || !isRecord(event.data)) return;
    const message = event.data;

    if (message.type === "interceptor:capture") {
      void chrome.runtime.sendMessage({
        type: "capture:page",
        capture: message.capture,
      });
      return;
    }

    if (
      message.type === "interceptor:application-cancel" &&
      typeof message.notificationId === "string"
    ) {
      void chrome.runtime.sendMessage({
        type: "capture:page-application-cancel",
        notificationId: message.notificationId,
      });
      return;
    }

    if (
      message.type === "interceptor:application" &&
      isRecord(message.application) &&
      typeof message.application.notificationId === "string"
    ) {
      const notificationId = message.application.notificationId;
      void Promise.resolve(
        chrome.runtime.sendMessage({
          type: "capture:page-application",
          application: message.application,
        }),
      )
        .then((response) => {
          if (
            isRecord(response) &&
            response.type === "ack" &&
            response.notificationId === notificationId
          ) {
            postToMain({ type: "interceptor:application-ack", notificationId });
          }
        })
        .catch(() => undefined);
    }
  });
}

installContentBridge();
