import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type SendResponse = (response: unknown) => void;
type RuntimeListener = (
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: SendResponse,
) => boolean;

describe("offscreen native entrypoint", () => {
  let listener: RuntimeListener;
  let sendMessage: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.resetModules();
    sendMessage = vi.fn();
    vi.stubGlobal("chrome", {
      runtime: {
        sendMessage,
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

  it("routes valid internal requests through the background native port", async () => {
    const response = { type: "cookies", request_id: "req-1", cookies: [] };
    sendMessage.mockResolvedValue(response);
    await import("../src/offscreen");

    const payload = { type: "get_cookies", request_id: "req-1" };
    const sendResponse = vi.fn();
    const result = listener(
      { type: "native:forward", payload },
      {},
      sendResponse,
    );

    expect(result).toBe(true);
    expect(sendMessage).toHaveBeenCalledWith({
      type: "native:host",
      payload,
    });
    await vi.waitFor(() => expect(sendResponse).toHaveBeenCalledWith(response));
  });

  it.each(["", "   "])(
    "rejects a malformed payload with request ID %j without forwarding it",
    async (requestId) => {
      await import("../src/offscreen");
      const sendResponse = vi.fn();

      const result = listener(
        {
          type: "native:forward",
          payload: { type: "get_cookies", request_id: requestId },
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

  it("rejects content-script senders without forwarding them", async () => {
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
    expect(sendMessage).not.toHaveBeenCalled();
  });

  it("ignores unrelated runtime messages", async () => {
    await import("../src/offscreen");
    const sendResponse = vi.fn();

    expect(listener({ type: "other" }, {}, sendResponse)).toBe(false);
    expect(sendResponse).not.toHaveBeenCalled();
    expect(sendMessage).not.toHaveBeenCalled();
  });
});
