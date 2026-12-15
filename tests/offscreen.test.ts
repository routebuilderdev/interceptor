import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type SendResponse = (response: unknown) => void;
type RuntimeListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse,
) => boolean;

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

describe("offscreen native entrypoint", () => {
  let port: FakePort;
  let listener: RuntimeListener;
  let connectNative: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    port = new FakePort();
    connectNative = vi.fn(() => port.asPort());
    vi.stubGlobal("chrome", {
      runtime: {
        connectNative,
        lastError: undefined,
        onMessage: {
          addListener: vi.fn((nextListener: RuntimeListener) => {
            listener = nextListener;
          }),
        },
      },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("connects to the native host and answers valid internal requests", async () => {
    await import("../src/offscreen");
    expect(connectNative).toHaveBeenCalledWith("com.interceptor.host");

    const payload = { type: "get_cookies", request_id: "req-1" };
    const sendResponse = vi.fn();
    const result = listener(
      { type: "native:forward", payload },
      {},
      sendResponse,
    );

    expect(result).toBe(true);
    expect(port.postMessage).toHaveBeenCalledWith(payload);
    const response = { type: "cookies", request_id: "req-1", cookies: [] };
    port.emitMessage(response);
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith(response));
  });

  it("rejects a malformed payload without posting to the host", async () => {
    await import("../src/offscreen");
    const sendResponse = vi.fn();

    const result = listener(
      {
        type: "native:forward",
        payload: { type: "get_cookies", request_id: "" },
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
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it("rejects content-script senders without posting to the host", async () => {
    await import("../src/offscreen");
    const sendResponse = vi.fn();

    const result = listener(
      {
        type: "native:forward",
        payload: { type: "get_cookies", request_id: "req-1" },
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
    expect(port.postMessage).not.toHaveBeenCalled();
  });

  it("ignores unrelated runtime messages", async () => {
    await import("../src/offscreen");
    const sendResponse = vi.fn();

    expect(listener({ type: "other" }, {}, sendResponse)).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
    expect(port.postMessage).not.toHaveBeenCalled();
  });
});
