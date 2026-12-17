import type { PageApplication, PageCapture } from "./capture-types";
import { installPageInterceptor } from "./page-interceptor";
import type { InterceptorRule } from "./rules";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function postToBridge(message: Record<string, unknown>): void {
  window.postMessage(message, window.location.href);
}

const pendingApplications = new Map<
  string,
  (acknowledged: boolean) => void
>();

function emitApplication(application: PageApplication): Promise<boolean> {
  return new Promise((resolve) => {
    pendingApplications.set(application.notificationId, resolve);
    postToBridge({ type: "interceptor:application", application });
  });
}

function cancelApplication(notificationId: string): Promise<void> {
  pendingApplications.delete(notificationId);
  postToBridge({ type: "interceptor:application-cancel", notificationId });
  return Promise.resolve();
}

const interceptor = installPageInterceptor({
  emitCapture(capture: PageCapture): void {
    postToBridge({ type: "interceptor:capture", capture });
  },
  emitApplication,
  cancelApplication,
});

window.addEventListener("message", (event) => {
  if (event.source !== window || !isRecord(event.data)) return;
  const message = event.data;

  if (message.type === "interceptor:rules" && Array.isArray(message.rules)) {
    interceptor.setRules(message.rules as InterceptorRule[]);
    postToBridge({ type: "interceptor:ready" });
    return;
  }

  if (
    message.type === "interceptor:application-ack" &&
    typeof message.notificationId === "string"
  ) {
    const resolve = pendingApplications.get(message.notificationId);
    if (resolve) {
      pendingApplications.delete(message.notificationId);
      resolve(true);
    }
  }
});
