import { BatchInterceptor } from "@mswjs/interceptors";
import { FetchInterceptor } from "@mswjs/interceptors/fetch";
import { XMLHttpRequestInterceptor } from "@mswjs/interceptors/XMLHttpRequest";
import type {
  CapturedBody,
  PageApplication,
  PageCapture,
} from "./capture-types";
import {
  selectPageRules,
  type InterceptorRule,
  type RuleSummary,
} from "./rules";

interface PageInterceptorOptions {
  emitCapture(capture: PageCapture): void;
  emitApplication(application: PageApplication): Promise<boolean>;
}

const ACK_TIMEOUT_MS = 250;
const NULL_BODY_STATUSES = new Set([204, 205, 304]);

function summary(rule: InterceptorRule): RuleSummary {
  return { id: rule.id, type: rule.action.type };
}

function sleep(milliseconds: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

export function installPageInterceptor(options: PageInterceptorOptions) {
  let rules: readonly InterceptorRule[] = [];
  const interceptor = new BatchInterceptor({
    name: "interceptor-page-rules",
    interceptors: [new FetchInterceptor(), new XMLHttpRequestInterceptor()],
  });

  async function requestBody(request: Request): Promise<CapturedBody | undefined> {
    const method = request.method.toUpperCase();
    return method === "GET" || method === "HEAD"
      ? undefined
      : { text: await request.clone().text() };
  }

  async function captureRequest(
    request: Request,
    appliedRules: RuleSummary[],
  ): Promise<PageCapture> {
    const body = await requestBody(request);
    return {
      url: request.url,
      method: request.method,
      headers: Array.from(request.headers.entries()).map(([name, value]) => ({
        name,
        value,
      })),
      ...(body === undefined ? {} : { body }),
      initiator: globalThis.location?.origin ?? "null",
      resourceType: "xmlhttprequest",
      timestamp: Date.now(),
      appliedRules,
    };
  }

  async function acknowledge(application: PageApplication): Promise<boolean> {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        options.emitApplication(application),
        new Promise<boolean>((resolve) => {
          timeout = setTimeout(() => resolve(false), ACK_TIMEOUT_MS);
        }),
      ]);
    } finally {
      if (timeout !== undefined) clearTimeout(timeout);
    }
  }

  interceptor.on("request", async ({ request, controller }) => {
    try {
      const { mock, delay } = selectPageRules(rules, {
        url: request.url,
        method: request.method,
        type: "xmlhttprequest",
        initiator: globalThis.location?.origin ?? "null",
      });
      const needsBody = !["GET", "HEAD"].includes(request.method.toUpperCase());
      if (!mock && !delay && !needsBody) return;

      if (delay) {
        await sleep(delay.action.milliseconds);
        if (request.signal.aborted) return;
      }

      const appliedRules: RuleSummary[] = [];
      if (mock) appliedRules.push(summary(mock));
      if (delay) appliedRules.push(summary(delay));

      if (mock) {
        const capture = await captureRequest(request, appliedRules);
        if (request.signal.aborted) return;
        const status = mock.action.status ?? 200;
        const response = new Response(
          NULL_BODY_STATUSES.has(status) ? null : mock.action.body,
          {
            status,
            statusText: mock.action.statusText,
            headers: mock.action.headers,
          },
        );
        controller.respondWith(response);
        try {
          options.emitCapture(capture);
        } catch {
          // The mock must still succeed if a capture receiver fails.
        }
        return;
      }

      if (delay || needsBody) {
        const body = await requestBody(request);
        if (request.signal.aborted) return;
        const acknowledged = await acknowledge({
          notificationId: crypto.randomUUID(),
          url: request.url,
          method: request.method,
          initiator: globalThis.location?.origin ?? "null",
          timestamp: Date.now(),
          ...(body === undefined ? {} : { body }),
          appliedRules,
        });
        if (!acknowledged || request.signal.aborted) return;
      }
    } catch {
      // An extension error must not prevent the original request.
    }
  });
  interceptor.apply();

  return {
    setRules(nextRules: readonly InterceptorRule[]): void {
      rules = nextRules;
    },
    dispose(): void {
      interceptor.dispose();
    },
  };
}
