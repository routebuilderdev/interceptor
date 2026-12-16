import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type SendResponse = (response: unknown) => void;
type RuntimeListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse,
) => boolean;
type ActionListener = (tab: chrome.tabs.Tab) => void | Promise<void>;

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
});
