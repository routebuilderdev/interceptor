import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type MessageListener = (message: unknown) => void;
type DisconnectListener = () => void;

class FakePort {
  readonly posted: unknown[] = [];
  private readonly messageListeners: MessageListener[] = [];
  private readonly disconnectListeners: DisconnectListener[] = [];

  readonly onMessage = {
    addListener: vi.fn((listener: MessageListener) => {
      this.messageListeners.push(listener);
    }),
  };

  readonly onDisconnect = {
    addListener: vi.fn((listener: DisconnectListener) => {
      this.disconnectListeners.push(listener);
    }),
  };

  readonly postMessage = vi.fn((message: unknown) => {
    this.posted.push(message);
  });

  asPort() {
    return this as unknown as chrome.runtime.Port;
  }

  emitMessage(message: unknown) {
    for (const listener of this.messageListeners) listener(message);
  }

  emitDisconnect() {
    for (const listener of this.disconnectListeners) listener();
  }
}

async function createRouter(port: FakePort) {
  const { createNativeRouter } = await import("../src/native-router");
  return createNativeRouter(() => port.asPort());
}

describe("native router", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("chrome", { runtime: { lastError: undefined } });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });
  it("correlates concurrent responses that arrive out of order", async () => {
    const port = new FakePort();
    const router = await createRouter(port);
    const first = router.forward({ type: "get_cookies", request_id: "req-1" });
    const second = router.forward({ type: "get_cookies", request_id: "req-2" });
    const secondResponse = {
      type: "cookies",
      request_id: "req-2",
      cookies: [],
    };
    const firstResponse = {
      type: "cookies",
      request_id: "req-1",
      cookies: [],
    };

    port.emitMessage(secondResponse);
    await expect(second).resolves.toEqual(secondResponse);
    port.emitMessage(firstResponse);
    await expect(first).resolves.toEqual(firstResponse);
  });

  it("rejects a duplicate pending request ID without losing the original", async () => {
    const port = new FakePort();
    const router = await createRouter(port);
    const original = router.forward({ type: "get_cookies", request_id: "same" });

    await expect(
      router.forward({ type: "get_cookies", request_id: "same" }),
    ).rejects.toThrow("already pending");

    const response = { type: "cookies", request_id: "same", cookies: [] };
    port.emitMessage(response);
    await expect(original).resolves.toEqual(response);
  });

  it("ignores an unknown response ID while a request is pending", async () => {
    const port = new FakePort();
    const router = await createRouter(port);
    const pending = router.forward({ type: "get_cookies", request_id: "known" });
    let settled = false;
    void pending.finally(() => {
      settled = true;
    });

    port.emitMessage({ type: "cookies", request_id: "unknown", cookies: [] });
    await Promise.resolve();
    expect(settled).toBe(false);

    const response = { type: "cookies", request_id: "known", cookies: [] };
    port.emitMessage(response);
    await expect(pending).resolves.toEqual(response);
  });

  it("rejects and removes a request when posting fails", async () => {
    const port = new FakePort();
    port.postMessage.mockImplementation(() => {
      throw new Error("broken pipe");
    });
    const router = await createRouter(port);

    await expect(
      router.forward({ type: "get_cookies", request_id: "failed" }),
    ).rejects.toThrow("broken pipe");
    await expect(
      router.forward({ type: "get_cookies", request_id: "failed" }),
    ).rejects.toThrow("broken pipe");
  });

  it("rejects every pending request when the native port disconnects", async () => {
    const port = new FakePort();
    const router = await createRouter(port);
    const first = router.forward({ type: "get_cookies", request_id: "req-1" });
    const second = router.forward({ type: "get_cookies", request_id: "req-2" });

    port.emitDisconnect();

    await expect(first).rejects.toThrow("Native messaging host disconnected");
    await expect(second).rejects.toThrow("Native messaging host disconnected");
  });

  it("reconnects 200 milliseconds after the native port disconnects", async () => {
    vi.useFakeTimers();
    const firstPort = new FakePort();
    const secondPort = new FakePort();
    const ports = [firstPort, secondPort];
    const connect = vi.fn(() => ports.shift()!.asPort());
    const { createNativeRouter } = await import("../src/native-router");
    const router = createNativeRouter(connect);
    const pending = router.forward({
      type: "get_cookies",
      request_id: "req-1",
    });

    firstPort.emitDisconnect();

    await expect(pending).rejects.toThrow(
      "Native messaging host disconnected",
    );
    await vi.advanceTimersByTimeAsync(199);
    expect(connect).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("resets backoff after a port remains stable for 1000 milliseconds", async () => {
    const firstPort = new FakePort();
    const secondPort = new FakePort();
    const thirdPort = new FakePort();
    const fourthPort = new FakePort();
    const ports = [firstPort, secondPort, thirdPort, fourthPort];
    const connect = vi.fn(() => ports.shift()!.asPort());
    const { createNativeRouter } = await import("../src/native-router");

    void createNativeRouter(connect);
    firstPort.emitDisconnect();
    await vi.advanceTimersByTimeAsync(200);
    await vi.advanceTimersByTimeAsync(500);
    secondPort.emitDisconnect();
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).toHaveBeenCalledTimes(3);

    await vi.advanceTimersByTimeAsync(1000);
    thirdPort.emitDisconnect();
    await vi.advanceTimersByTimeAsync(199);
    expect(connect).toHaveBeenCalledTimes(3);
    await vi.advanceTimersByTimeAsync(1);
    expect(connect).toHaveBeenCalledTimes(4);
  });

  it("applies capped backoff when native connections fail", async () => {
    const connect = vi.fn(() => {
      throw new Error("host unavailable");
    });
    const { createNativeRouter } = await import("../src/native-router");

    void createNativeRouter(connect);

    let attempts = 1;
    expect(connect).toHaveBeenCalledTimes(attempts);
    for (const delay of [200, 1000, 3000, 5000, 5000]) {
      await vi.advanceTimersByTimeAsync(delay - 1);
      expect(connect).toHaveBeenCalledTimes(attempts);
      await vi.advanceTimersByTimeAsync(1);
      attempts += 1;
      expect(connect).toHaveBeenCalledTimes(attempts);
    }
  });

  it("shares one failed immediate reconnect between concurrent callers", async () => {
    const firstPort = new FakePort();
    let attempts = 0;
    const connect = vi.fn(() => {
      attempts += 1;
      if (attempts === 1) return firstPort.asPort();
      throw new Error("host unavailable");
    });
    const { createNativeRouter } = await import("../src/native-router");
    const router = createNativeRouter(connect);
    firstPort.emitDisconnect();

    const first = router.forward({ type: "get_cookies", request_id: "req-1" });
    const second = router.forward({ type: "get_cookies", request_id: "req-2" });

    await expect(first).rejects.toThrow("Native messaging host disconnected");
    await expect(second).rejects.toThrow("Native messaging host disconnected");
    expect(connect).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(1000);
    expect(connect).toHaveBeenCalledTimes(3);
  });

  it("shares one immediate reconnect between concurrent callers", async () => {
    const firstPort = new FakePort();
    const secondPort = new FakePort();
    const ports = [firstPort, secondPort];
    const connect = vi.fn(() => ports.shift()!.asPort());
    const { createNativeRouter } = await import("../src/native-router");
    const router = createNativeRouter(connect);
    firstPort.emitDisconnect();
    const firstPayload = { type: "get_cookies", request_id: "req-1" };
    const secondPayload = { type: "get_cookies", request_id: "req-2" };

    const first = router.forward(firstPayload);
    const second = router.forward(secondPayload);
    void first.catch(() => undefined);
    void second.catch(() => undefined);

    expect(connect).toHaveBeenCalledTimes(2);
    expect(secondPort.postMessage).toHaveBeenNthCalledWith(1, firstPayload);
    expect(secondPort.postMessage).toHaveBeenNthCalledWith(2, secondPayload);
    const firstResponse = {
      type: "cookies",
      request_id: "req-1",
      cookies: [],
    };
    const secondResponse = {
      type: "cookies",
      request_id: "req-2",
      cookies: [],
    };
    secondPort.emitMessage(secondResponse);
    await expect(second).resolves.toEqual(secondResponse);
    secondPort.emitMessage(firstResponse);
    await expect(first).resolves.toEqual(firstResponse);
    await vi.advanceTimersByTimeAsync(5000);
    expect(connect).toHaveBeenCalledTimes(2);
  });

  it("reads disconnect diagnostics before ignoring stale port events", async () => {
    const readLastError = vi.fn(() => ({ message: "stale disconnect" }));
    vi.stubGlobal("chrome", {
      runtime: {
        get lastError() {
          return readLastError();
        },
      },
    });
    const firstPort = new FakePort();
    const secondPort = new FakePort();
    const ports = [firstPort, secondPort];
    const connect = vi.fn(() => ports.shift()!.asPort());
    const { createNativeRouter } = await import("../src/native-router");
    const router = createNativeRouter(connect);
    firstPort.emitDisconnect();
    const pending = router.forward({
      type: "get_cookies",
      request_id: "current",
    });
    void pending.catch(() => undefined);

    firstPort.emitDisconnect();

    expect(readLastError).toHaveBeenCalledTimes(2);
    secondPort.emitMessage({
      type: "cookies",
      request_id: "current",
      cookies: [],
    });
    await expect(pending).resolves.toEqual({
      type: "cookies",
      request_id: "current",
      cookies: [],
    });
  });

  it("ignores stale port events after reconnecting", async () => {
    const firstPort = new FakePort();
    const secondPort = new FakePort();
    const ports = [firstPort, secondPort];
    const connect = vi.fn(() => ports.shift()!.asPort());
    const { createNativeRouter } = await import("../src/native-router");
    const router = createNativeRouter(connect);
    firstPort.emitDisconnect();
    const pending = router.forward({
      type: "get_cookies",
      request_id: "current",
    });
    let settled = false;
    void pending.then(
      () => {
        settled = true;
      },
      () => {
        settled = true;
      },
    );

    firstPort.emitMessage({
      type: "cookies",
      request_id: "current",
      cookies: ["stale"],
    });
    firstPort.emitDisconnect();
    await Promise.resolve();
    expect(settled).toBe(false);

    const response = {
      type: "cookies",
      request_id: "current",
      cookies: [],
    };
    secondPort.emitMessage(response);
    await expect(pending).resolves.toEqual(response);
  });
});
