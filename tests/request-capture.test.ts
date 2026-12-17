import { describe, expect, it, vi } from "vitest";
import { createRequestCapture } from "../src/request-capture";
import type {
  CapturedRequest,
  PageApplication,
  PageCapture,
} from "../src/capture-types";
import type { InterceptorRule } from "../src/rules";

function details(requestId: string, url: string, timeStamp = 1000) {
  return {
    requestId,
    url,
    method: "POST",
    tabId: 7,
    frameId: 0,
    parentFrameId: -1,
    initiator: "https://app.test",
    timeStamp,
    type: "xmlhttprequest" as const,
    documentLifecycle: "active" as const,
    frameType: "outermost_frame" as const,
  };
}

function completed(requestId: string, url: string, timeStamp = 2000) {
  return {
    ...details(requestId, url, timeStamp),
    fromCache: false,
    statusCode: 200,
    statusLine: "200 OK",
  };
}

function redirected(requestId: string, url: string, redirectUrl: string) {
  return {
    ...details(requestId, url, 1100),
    fromCache: false,
    statusCode: 302,
    statusLine: "302 Found",
    redirectUrl,
  };
}

function errored(requestId: string, url: string) {
  return {
    ...details(requestId, url, 1200),
    fromCache: false,
    error: "net::ERR_BLOCKED_BY_CLIENT",
  };
}

function rule(
  id: number,
  type: InterceptorRule["action"]["type"],
  regexFilter = "api",
): InterceptorRule {
  return {
    id,
    condition: { regexFilter },
    action:
      type === "mock"
        ? { type, body: "ok" }
        : type === "delay"
          ? { type, milliseconds: 50 }
          : type === "redirect"
            ? { type, url: "https://target.test" }
            : type === "modifyHeaders"
              ? {
                  type,
                  requestHeaders: [
                    { header: "x-request", operation: "set", value: "yes" },
                  ],
                }
              : type === "mapLocal"
                ? { type, url: "http://localhost:3000" }
                : { type: "block" },
  };
}

function harness(rules: InterceptorRule[] = []) {
  const emitted: CapturedRequest[] = [];
  const getRules = vi.fn(async () => rules);
  const emit = vi.fn(async (capture: CapturedRequest) => {
    emitted.push(capture);
  });
  const capture = createRequestCapture({ getRules, emit });
  return { capture, emitted, getRules, emit };
}

function application(
  notificationId: string,
  ruleId: number,
  timestamp: number,
): PageApplication {
  return {
    notificationId,
    url: "https://api.test/users",
    method: "POST",
    initiator: "https://app.test",
    timestamp,
    appliedRules: [{ id: ruleId, type: "delay" }],
  };
}

const sender = { tabId: 7, frameId: 0 };

describe("webRequest capture", () => {
  it("emits the full request with final headers and readable raw body", async () => {
    const { capture, emitted } = harness([rule(1, "modifyHeaders")]);
    capture.onBeforeRequest({
      ...details("req-1", "https://api.test/users", 1000),
      requestBody: {
        raw: [
          { bytes: Uint8Array.from([123, 34, 107, 34, 125]).buffer },
          { file: "/tmp/upload.bin" },
        ],
      },
    });
    capture.onSendHeaders({
      ...details("req-1", "https://api.test/users", 1010),
      requestHeaders: [
        { name: "content-type", value: "application/json" },
        { name: "x-binary", binaryValue: [0, 255] },
      ],
    });

    await capture.onCompleted(completed("req-1", "https://api.test/users"));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      requestId: "req-1",
      url: "https://api.test/users",
      finalUrl: "https://api.test/users",
      method: "POST",
      tabId: 7,
      frameId: 0,
      initiator: "https://app.test",
      resourceType: "xmlhttprequest",
      timestamp: 1000,
      headers: [
        { name: "content-type", value: "application/json" },
        { name: "x-binary", binaryValueBase64: "AP8=" },
      ],
      body: {
        raw: [{ bytesBase64: "eyJrIn0=" }, { file: "/tmp/upload.bin" }],
        text: "{\"k\"}",
      },
      matchedRules: [{ id: 1, type: "modifyHeaders" }],
      appliedRules: [],
    });
    expect(emitted[0].hops).toHaveLength(1);
  });

  it("preserves non-UTF-8 bytes only as base64", async () => {
    const { capture, emitted } = harness();
    capture.onBeforeRequest({
      ...details("req-binary", "https://api.test/binary"),
      requestBody: { raw: [{ bytes: Uint8Array.from([255, 254]).buffer }] },
    });

    await capture.onCompleted(completed("req-binary", "https://api.test/binary"));

    expect(emitted[0].body).toEqual({
      raw: [{ bytesBase64: "//4=" }],
    });
  });

  it("preserves form data and body errors", async () => {
    const { capture, emitted } = harness();
    capture.onBeforeRequest({
      ...details("req-form", "https://api.test/form"),
      requestBody: { formData: { name: ["first", "second"] } },
    });
    await capture.onCompleted(completed("req-form", "https://api.test/form"));
    capture.onBeforeRequest({
      ...details("req-error", "https://api.test/error"),
      requestBody: { error: "body unavailable" },
    });
    await capture.onCompleted(completed("req-error", "https://api.test/error"));

    expect(emitted[0].body).toEqual({
      formData: { name: ["first", "second"] },
    });
    expect(emitted[1].body).toEqual({ error: "body unavailable" });
  });

  it("emits one capture with full data for every redirect hop", async () => {
    const { capture, emitted } = harness([
      rule(1, "redirect", "start"),
      rule(2, "modifyHeaders", "target"),
    ]);
    capture.onBeforeRequest(details("req-chain", "https://api.test/start", 1000));
    capture.onSendHeaders({
      ...details("req-chain", "https://api.test/start", 1001),
      requestHeaders: [{ name: "x-first", value: "1" }],
    });
    await capture.onBeforeRedirect(
      redirected("req-chain", "https://api.test/start", "https://api.test/target"),
    );
    capture.onBeforeRequest(details("req-chain", "https://api.test/target", 1100));
    capture.onSendHeaders({
      ...details("req-chain", "https://api.test/target", 1101),
      requestHeaders: [{ name: "x-second", value: "2" }],
    });

    await capture.onCompleted(completed("req-chain", "https://api.test/target", 1200));

    expect(emitted).toHaveLength(1);
    expect(emitted[0].url).toBe("https://api.test/start");
    expect(emitted[0].finalUrl).toBe("https://api.test/target");
    expect(emitted[0].hops).toHaveLength(2);
    expect(emitted[0].hops[0]).toMatchObject({
      url: "https://api.test/start",
      headers: [{ name: "x-first", value: "1" }],
      redirectUrl: "https://api.test/target",
    });
    expect(emitted[0].hops[1]).toMatchObject({
      url: "https://api.test/target",
      headers: [{ name: "x-second", value: "2" }],
    });
    expect(emitted[0].matchedRules).toEqual([
      { id: 1, type: "redirect" },
      { id: 2, type: "modifyHeaders" },
    ]);
  });

  it("emits a data redirect on its terminal redirect event only once", async () => {
    const { capture, emitted } = harness();
    capture.onBeforeRequest(details("req-data", "https://api.test/start"));

    await capture.onBeforeRedirect(
      redirected("req-data", "https://api.test/start", "data:text/plain,mocked"),
    );
    await capture.onCompleted(completed("req-data", "data:text/plain,mocked"));

    expect(emitted).toHaveLength(1);
    expect(emitted[0].finalUrl).toBe("data:text/plain,mocked");
  });

  it("emits a blocked request with its error and matched rule", async () => {
    const { capture, emitted } = harness([rule(4, "block")]);
    capture.onBeforeRequest(details("req-block", "https://api.test/block"));

    await capture.onErrorOccurred(errored("req-block", "https://api.test/block"));

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      requestId: "req-block",
      error: "net::ERR_BLOCKED_BY_CLIENT",
      matchedRules: [{ id: 4, type: "block" }],
    });
  });

  it("emits a network capture with unavailable metadata when rule loading fails", async () => {
    const emitted: CapturedRequest[] = [];
    const capture = createRequestCapture({
      getRules: async () => {
        throw new Error("rules unavailable");
      },
      emit: async (value) => {
        emitted.push(value);
      },
    });
    capture.onBeforeRequest(details("req-rule-error", "https://api.test/race"));

    await capture.onCompleted(
      completed("req-rule-error", "https://api.test/race"),
    );

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      matchedRules: [],
      matchedRulesError: "rules unavailable",
    });
  });

  it("waits for asynchronous rule loading before terminal emission", async () => {
    let resolveRules: ((rules: InterceptorRule[]) => void) | undefined;
    const emitted: CapturedRequest[] = [];
    const capture = createRequestCapture({
      getRules: () =>
        new Promise<InterceptorRule[]>((resolve) => {
          resolveRules = resolve;
        }),
      emit: async (value) => {
        emitted.push(value);
      },
    });
    capture.onBeforeRequest(details("req-race", "https://api.test/race"));
    const finishing = capture.onCompleted(completed("req-race", "https://api.test/race"));

    await vi.waitFor(() => expect(resolveRules).toBeDefined());
    expect(emitted).toHaveLength(0);
    resolveRules?.([rule(8, "block")]);
    await finishing;

    expect(emitted[0].matchedRules).toEqual([{ id: 8, type: "block" }]);
  });
});

describe("page application and capture correlation", () => {
  it("correlates acknowledged delays FIFO without duplicate captures", async () => {
    const { capture, emitted } = harness([
      rule(9, "delay"),
      rule(10, "delay"),
    ]);
    capture.onPageApplication(
      { ...application("notice-1", 9, 1000), body: { text: "first" } },
      sender,
    );
    capture.onPageApplication(
      { ...application("notice-2", 9, 1001), body: { text: "second" } },
      sender,
    );
    capture.onBeforeRequest({
      ...details("req-delay-1", "https://api.test/users", 1010),
      requestBody: { error: "Unknown error." },
    });
    await capture.onCompleted(completed("req-delay-1", "https://api.test/users"));
    capture.onBeforeRequest({
      ...details("req-delay-2", "https://api.test/users", 1011),
      requestBody: { error: "Unknown error." },
    });
    await capture.onCompleted(completed("req-delay-2", "https://api.test/users"));

    expect(emitted).toHaveLength(2);
    expect(emitted[0].body).toEqual({ text: "first" });
    expect(emitted[0].appliedRules).toEqual([{ id: 9, type: "delay" }]);
    expect(emitted[0].appliedRulesSource).toBe("page");
    expect(emitted[1].body).toEqual({ text: "second" });
    expect(emitted[1].appliedRules).toEqual([{ id: 9, type: "delay" }]);
  });

  it("uses an acknowledged page body when webRequest cannot provide it", async () => {
    const { capture, emitted } = harness();
    capture.onPageApplication(
      {
        ...application("body-notice", 9, 1000),
        appliedRules: [],
        body: { text: "{\"hello\":\"world\"}" },
      },
      sender,
    );
    capture.onBeforeRequest({
      ...details("req-body-fallback", "https://api.test/users"),
      requestBody: { error: "Unknown error." },
    });

    await capture.onCompleted(
      completed("req-body-fallback", "https://api.test/users"),
    );

    expect(emitted[0].body).toEqual({ text: "{\"hello\":\"world\"}" });
  });

  it("removes a cancelled application before an identical retry", async () => {
    const { capture, emitted } = harness([rule(9, "delay")]);
    capture.onPageApplication(application("cancel-me", 9, 1000), sender);
    capture.onPageApplicationCancel("cancel-me", sender);
    capture.onBeforeRequest(details("req-retry", "https://api.test/users", 1010));
    await capture.onCompleted(completed("req-retry", "https://api.test/users"));

    expect(emitted[0].appliedRules).toEqual([]);
  });

  it("drops page-reported rules that are not the selected registered delay", async () => {
    const { capture, emitted } = harness([rule(9, "delay")]);
    capture.onPageApplication(application("forged", 999, 1000), sender);
    capture.onBeforeRequest(details("req-forged", "https://api.test/users", 1010));
    await capture.onCompleted(completed("req-forged", "https://api.test/users"));

    expect(emitted[0].matchedRules).toEqual([{ id: 9, type: "delay" }]);
    expect(emitted[0].appliedRules).toEqual([]);
  });

  it("expires an unmatched delay application after 30 seconds", async () => {
    const { capture, emitted } = harness([rule(9, "delay")]);
    capture.onPageApplication(application("old", 9, 1000), sender);
    capture.onBeforeRequest(details("req-late", "https://api.test/users", 31001));
    await capture.onCompleted(completed("req-late", "https://api.test/users"));

    expect(emitted[0].appliedRules).toEqual([]);
  });

  it("emits a synthetic capture with unavailable metadata when rule loading fails", async () => {
    const emitted: CapturedRequest[] = [];
    const capture = createRequestCapture({
      getRules: async () => {
        throw new Error("rules unavailable");
      },
      emit: async (value) => {
        emitted.push(value);
      },
    });
    const pageCapture: PageCapture = {
      url: "https://api.test/mock",
      method: "POST",
      headers: [],
      body: { text: "payload" },
      initiator: "https://app.test",
      resourceType: "xmlhttprequest",
      timestamp: 1000,
      appliedRules: [{ id: 5, type: "mock" }],
    };

    await capture.onPageCapture(pageCapture, sender);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      matchedRules: [],
      appliedRules: [],
      matchedRulesError: "rules unavailable",
    });
  });

  it("drops forged applied IDs from a synthetic page capture", async () => {
    const { capture, emitted } = harness([rule(5, "mock")]);
    const pageCapture: PageCapture = {
      url: "https://api.test/mock",
      method: "POST",
      headers: [],
      body: { text: "payload" },
      initiator: "https://app.test",
      resourceType: "xmlhttprequest",
      timestamp: 1000,
      appliedRules: [{ id: 999, type: "mock" }],
    };

    await capture.onPageCapture(pageCapture, sender);

    expect(emitted[0].appliedRules).toEqual([]);
  });

  it("recomputes DNR-backed matches for a synthetic page mock", async () => {
    const { capture, emitted } = harness([
      rule(3, "redirect"),
      rule(5, "mock"),
    ]);
    const pageCapture: PageCapture = {
      url: "https://api.test/mock",
      method: "POST",
      headers: [{ name: "content-type", value: "application/json" }],
      body: { text: "{\"x\":1}" },
      initiator: "https://app.test",
      resourceType: "xmlhttprequest",
      timestamp: 1000,
      appliedRules: [{ id: 5, type: "mock" }],
    };

    await capture.onPageCapture(pageCapture, sender);

    expect(emitted).toHaveLength(1);
    expect(emitted[0]).toMatchObject({
      url: "https://api.test/mock",
      finalUrl: "https://api.test/mock",
      tabId: 7,
      frameId: 0,
      matchedRules: [
        { id: 3, type: "redirect" },
        { id: 5, type: "mock" },
      ],
      appliedRules: [{ id: 5, type: "mock" }],
      appliedRulesSource: "page",
    });
    expect(emitted[0].requestId).toMatch(/^page:/);
    expect(emitted[0].hops).toHaveLength(1);
  });
});
