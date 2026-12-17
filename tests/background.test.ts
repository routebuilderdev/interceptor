import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type SendResponse = (response: unknown) => void;
type RuntimeListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse,
) => boolean;
type ActionListener = (tab: chrome.tabs.Tab) => void | Promise<void>;
type WebRequestListener = (details: any) => void | Promise<void>;

function requestDetails(requestId: string, url: string) {
  return {
    requestId,
    url,
    method: "POST",
    tabId: 7,
    frameId: 0,
    parentFrameId: -1,
    initiator: "https://app.test",
    timeStamp: 1000,
    type: "xmlhttprequest" as const,
    documentLifecycle: "active" as const,
    frameType: "outermost_frame" as const,
  };
}

class FakePort {
  private messageListener: ((message: unknown) => void) | undefined;

  readonly onMessage = {
    addListener: vi.fn((listener: (message: unknown) => void) => {
      this.messageListener = listener;
    }),
  };

  readonly onDisconnect = {
    addListener: vi.fn(),
  };

  readonly postMessage = vi.fn();

  asPort() {
    return this as unknown as chrome.runtime.Port;
  }

  emitMessage(message: unknown) {
    this.messageListener?.(message);
  }
}

describe("background lifecycle", () => {
  let actionListener: ActionListener;
  let runtimeListener: RuntimeListener;
  let getContexts: ReturnType<typeof vi.fn>;
  let createDocument: ReturnType<typeof vi.fn>;
  let openPanel: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;
  let nativePort: FakePort;
  let connectNative: ReturnType<typeof vi.fn>;
  let updateDynamicRules: ReturnType<typeof vi.fn>;
  let isRegexSupported: ReturnType<typeof vi.fn>;
  let storageGet: ReturnType<typeof vi.fn>;
  let storageSet: ReturnType<typeof vi.fn>;
  let storedRules: unknown[];
  let webRequestListeners: Record<string, WebRequestListener>;
  let webRequestEvents: Record<
    string,
    { addListener: ReturnType<typeof vi.fn> }
  >;

  beforeEach(() => {
    vi.resetModules();
    actionListener = () => {
      throw new Error("action listener not registered");
    };
    runtimeListener = () => {
      throw new Error("runtime listener not registered");
    };
    getContexts = vi.fn();
    createDocument = vi.fn().mockResolvedValue(undefined);
    openPanel = vi.fn().mockResolvedValue(undefined);
    sendMessage = vi.fn();
    nativePort = new FakePort();
    connectNative = vi.fn(() => nativePort.asPort());
    updateDynamicRules = vi.fn().mockResolvedValue(undefined);
    isRegexSupported = vi.fn().mockResolvedValue({ isSupported: true });
    storedRules = [];
    storageGet = vi.fn(async () => ({ rules: storedRules }));
    storageSet = vi.fn(async (items: { rules: unknown[] }) => {
      storedRules = items.rules;
    });
    webRequestListeners = {};
    webRequestEvents = {};
    const webRequestEvent = (name: string) => {
      webRequestEvents[name] = {
        addListener: vi.fn((listener: WebRequestListener) => {
          webRequestListeners[name] = listener;
        }),
      };
      return webRequestEvents[name];
    };
    vi.stubGlobal("chrome", {
      action: {
        onClicked: {
          addListener: vi.fn((listener: ActionListener) => {
            actionListener = listener;
          }),
        },
      },
      offscreen: { createDocument },
      sidePanel: { open: openPanel },
      declarativeNetRequest: { updateDynamicRules, isRegexSupported },
      storage: { local: { get: storageGet, set: storageSet } },
      webRequest: {
        onBeforeRequest: webRequestEvent("beforeRequest"),
        onSendHeaders: webRequestEvent("sendHeaders"),
        onBeforeRedirect: webRequestEvent("beforeRedirect"),
        onCompleted: webRequestEvent("completed"),
        onErrorOccurred: webRequestEvent("errorOccurred"),
      },
      runtime: {
        connectNative,
        getContexts,
        getURL: vi.fn((path: string) => `chrome-extension://test/${path}`),
        sendMessage,
        onMessage: {
          addListener: vi.fn((listener: RuntimeListener) => {
            runtimeListener = listener;
          }),
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("opens the side panel before creating the offscreen document", async () => {
    getContexts.mockResolvedValue([]);
    await import("../src/background");

    await actionListener({ windowId: 7 } as chrome.tabs.Tab);

    expect(openPanel).toHaveBeenCalledWith({ windowId: 7 });
    expect(createDocument).toHaveBeenCalledWith({
      url: "offscreen.html",
      reasons: ["WORKERS"],
      justification: expect.stringContaining("native"),
    });
    expect(openPanel.mock.invocationCallOrder[0]).toBeLessThan(
      createDocument.mock.invocationCallOrder[0],
    );
    expect(connectNative).toHaveBeenCalledWith("com.interceptor.host");
  });

  it("reuses an existing offscreen document", async () => {
    getContexts.mockResolvedValue([{ contextId: "existing" }]);
    const { ensureOffscreenDocument } = await import("../src/background");

    await ensureOffscreenDocument();

    expect(getContexts).toHaveBeenCalledWith({
      contextTypes: ["OFFSCREEN_DOCUMENT"],
      documentUrls: ["chrome-extension://test/offscreen.html"],
    });
    expect(createDocument).not.toHaveBeenCalled();
  });

  it("shares one creation between concurrent callers", async () => {
    getContexts.mockResolvedValue([]);
    let finishCreation: (() => void) | undefined;
    createDocument.mockImplementation(
      () =>
        new Promise<void>((resolve) => {
          finishCreation = resolve;
        }),
    );
    const { ensureOffscreenDocument } = await import("../src/background");

    const first = ensureOffscreenDocument();
    const second = ensureOffscreenDocument();
    await vi.waitFor(() => expect(createDocument).toHaveBeenCalledTimes(1));
    finishCreation?.();
    await Promise.all([first, second]);

    expect(createDocument).toHaveBeenCalledTimes(1);
  });

  it("forwards a valid native request and returns the offscreen response", async () => {
    getContexts.mockResolvedValue([{ contextId: "existing" }]);
    const response = { type: "cookies", request_id: "req-1", cookies: [] };
    sendMessage.mockResolvedValue(response);
    await import("../src/background");
    const payload = {
      type: "get_cookies",
      request_id: "req-1",
      url: "https://example.com",
    };
    const sendResponse = vi.fn();

    const result = runtimeListener(
      { type: "native", payload },
      {},
      sendResponse,
    );

    expect(result).toBe(true);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith(response));
    expect(sendMessage).toHaveBeenCalledWith({
      type: "native:forward",
      payload,
    });
  });

  it("routes offscreen requests through the background native port", async () => {
    await import("../src/background");
    const payload = {
      type: "get_cookies",
      request_id: "req-1",
      url: "https://example.com",
    };
    const sendResponse = vi.fn();

    const result = runtimeListener(
      { type: "native:host", payload },
      {},
      sendResponse,
    );

    expect(result).toBe(true);
    expect(connectNative).toHaveBeenCalledWith("com.interceptor.host");
    expect(nativePort.postMessage).toHaveBeenCalledWith(payload);
    const response = { type: "cookies", request_id: "req-1", cookies: [] };
    nativePort.emitMessage(response);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith(response));
  });

  it.each(["", "   "])(
    "rejects an invalid native payload with request ID %j without forwarding it",
    async (requestId) => {
      await import("../src/background");
      const sendResponse = vi.fn();

      const result = runtimeListener(
        {
          type: "native",
          payload: {
            type: "get_cookies",
            request_id: requestId,
            url: "https://example.com",
          },
        },
        {},
        sendResponse,
      );

      expect(result).toBe(true);
      await vi.waitFor(() =>
        expect(sendResponse).toHaveBeenCalledWith({
          type: "error",
          request_id: null,
          error: expect.any(String),
        }),
      );
      expect(sendMessage).not.toHaveBeenCalled();
    },
  );

  it.each(["native", "native:host"])(
    "rejects content-script %s requests",
    async (messageType) => {
      await import("../src/background");
      const sendResponse = vi.fn();

      const result = runtimeListener(
        {
          type: messageType,
          payload: {
            type: "get_cookies",
            request_id: "req-1",
            url: "https://example.com",
          },
        },
        { tab: { id: 1 } as chrome.tabs.Tab },
        sendResponse,
      );

      expect(result).toBe(true);
      await vi.waitFor(() =>
        expect(sendResponse).toHaveBeenCalledWith({
          type: "error",
          request_id: "req-1",
          error: expect.any(String),
        }),
      );
      expect(sendMessage).not.toHaveBeenCalled();
    },
  );

  it("ignores unrelated runtime messages", async () => {
    await import("../src/background");
    const sendResponse = vi.fn();

    expect(runtimeListener({ type: "other" }, {}, sendResponse)).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("returns a correlated error when offscreen forwarding fails", async () => {
    getContexts.mockResolvedValue([{ contextId: "existing" }]);
    sendMessage.mockRejectedValue(new Error("offscreen unavailable"));
    await import("../src/background");
    const sendResponse = vi.fn();

    const result = runtimeListener(
      {
        type: "native",
        payload: {
          type: "get_cookies",
          request_id: "req-1",
          url: "https://example.com",
        },
      },
      {},
      sendResponse,
    );

    expect(result).toBe(true);
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({
        type: "error",
        request_id: "req-1",
        error: "offscreen unavailable",
      }),
    );
  });

  it("registers non-blocking webRequest listeners with full request details", async () => {
    await import("../src/background");

    expect(webRequestEvents.beforeRequest.addListener).toHaveBeenCalledWith(
      expect.any(Function),
      { urls: ["<all_urls>"] },
      ["requestBody", "extraHeaders"],
    );
    expect(webRequestEvents.sendHeaders.addListener).toHaveBeenCalledWith(
      expect.any(Function),
      { urls: ["<all_urls>"] },
      ["requestHeaders", "extraHeaders"],
    );
    for (const name of ["beforeRedirect", "completed", "errorOccurred"]) {
      expect(webRequestEvents[name].addListener).toHaveBeenCalledWith(
        expect.any(Function),
        { urls: ["<all_urls>"] },
      );
    }
  });

  it("adds a DNR rule from the side panel", async () => {
    await import("../src/background");
    const rule = {
      id: 1,
      condition: { regexFilter: "api" },
      action: { type: "block" },
    };
    const sendResponse = vi.fn();

    const result = runtimeListener(
      { type: "rules:add", rule },
      { url: "chrome-extension://test/sidepanel.html" },
      sendResponse,
    );

    expect(result).toBe(true);
    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({ type: "rule", rule }),
    );
    expect(updateDynamicRules).toHaveBeenCalledWith({
      addRules: [
        {
          id: 1,
          condition: { regexFilter: "api" },
          action: { type: "block" },
        },
      ],
    });
  });

  it.each([
    ["content script", { tab: { id: 1 } as chrome.tabs.Tab }],
    ["offscreen document", { url: "chrome-extension://test/offscreen.html" }],
  ])("rejects rule adds from a %s", async (_name, sender) => {
    await import("../src/background");
    const sendResponse = vi.fn();

    runtimeListener(
      {
        type: "rules:add",
        rule: {
          id: 1,
          condition: { regexFilter: "api" },
          action: { type: "block" },
        },
      },
      sender,
      sendResponse,
    );

    await vi.waitFor(() =>
      expect(sendResponse).toHaveBeenCalledWith({
        type: "error",
        error: expect.any(String),
      }),
    );
    expect(updateDynamicRules).not.toHaveBeenCalled();
  });

  it("acknowledges a delay before correlating its capture broadcast", async () => {
    storedRules = [
      {
        id: 9,
        condition: { regexFilter: "api" },
        action: { type: "delay", milliseconds: 50 },
      },
    ];
    await import("../src/background");
    const application = {
      notificationId: "notice-1",
      url: "https://api.test/users",
      method: "POST",
      initiator: "https://app.test",
      timestamp: 1000,
      appliedRules: [{ id: 9, type: "delay" }],
    };
    const sendResponse = vi.fn();

    runtimeListener(
      { type: "capture:page-application", application },
      { tab: { id: 7 } as chrome.tabs.Tab, frameId: 0 },
      sendResponse,
    );

    expect(sendResponse).toHaveBeenCalledWith({
      type: "ack",
      notificationId: "notice-1",
    });
    webRequestListeners.beforeRequest(
      requestDetails("req-delay", "https://api.test/users"),
    );
    await webRequestListeners.completed({
      ...requestDetails("req-delay", "https://api.test/users"),
      fromCache: false,
      statusCode: 200,
      statusLine: "200 OK",
    });

    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "capture:request",
        capture: expect.objectContaining({
          requestId: "req-delay",
          appliedRules: [{ id: 9, type: "delay" }],
          matchedRules: [{ id: 9, type: "delay" }],
        }),
      }),
    );
  });

  it("cancels a recorded page application by notification ID", async () => {
    storedRules = [
      {
        id: 9,
        condition: { regexFilter: "api" },
        action: { type: "delay", milliseconds: 50 },
      },
    ];
    await import("../src/background");
    const application = {
      notificationId: "cancel-1",
      url: "https://api.test/users",
      method: "POST",
      initiator: "https://app.test",
      timestamp: 1000,
      appliedRules: [{ id: 9, type: "delay" }],
    };
    runtimeListener(
      { type: "capture:page-application", application },
      { tab: { id: 7 } as chrome.tabs.Tab, frameId: 0 },
      vi.fn(),
    );

    runtimeListener(
      { type: "capture:page-application-cancel", notificationId: "cancel-1" },
      { tab: { id: 7 } as chrome.tabs.Tab, frameId: 0 },
      vi.fn(),
    );
    webRequestListeners.beforeRequest(
      requestDetails("req-cancelled", "https://api.test/users"),
    );
    await webRequestListeners.completed({
      ...requestDetails("req-cancelled", "https://api.test/users"),
      fromCache: false,
      statusCode: 200,
      statusLine: "200 OK",
    });

    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "capture:request",
        capture: expect.objectContaining({ appliedRules: [] }),
      }),
    );
  });

  it("recomputes matches and fills sender details for a page mock", async () => {
    storedRules = [
      {
        id: 3,
        condition: { regexFilter: "api" },
        action: { type: "redirect", url: "https://target.test" },
      },
      {
        id: 5,
        condition: { regexFilter: "api" },
        action: { type: "mock", body: "ok" },
      },
    ];
    await import("../src/background");
    const pageCapture = {
      url: "https://api.test/mock",
      method: "POST",
      headers: [{ name: "content-type", value: "application/json" }],
      body: { text: "{\"x\":1}" },
      initiator: "https://app.test",
      resourceType: "xmlhttprequest",
      timestamp: 1000,
      appliedRules: [{ id: 5, type: "mock" }],
    };

    runtimeListener(
      { type: "capture:page", capture: pageCapture },
      { tab: { id: 7 } as chrome.tabs.Tab, frameId: 2 },
      vi.fn(),
    );

    await vi.waitFor(() =>
      expect(sendMessage).toHaveBeenCalledWith({
        type: "capture:request",
        capture: expect.objectContaining({
          url: "https://api.test/mock",
          tabId: 7,
          frameId: 2,
          matchedRules: [
            { id: 3, type: "redirect" },
            { id: 5, type: "mock" },
          ],
          appliedRules: [{ id: 5, type: "mock" }],
        }),
      }),
    );
  });

  it.each(["capture:page", "capture:page-application"])(
    "rejects %s without a tab sender",
    async (type) => {
      await import("../src/background");
      const sendResponse = vi.fn();
      const payload = type === "capture:page" ? "capture" : "application";

      const result = runtimeListener(
        { type, [payload]: {} },
        {},
        sendResponse,
      );

      expect(result).toBe(false);
      expect(sendResponse).not.toHaveBeenCalled();
      expect(sendMessage).not.toHaveBeenCalled();
    },
  );
});
