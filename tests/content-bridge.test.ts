import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { InterceptorRule } from "../src/rules";

type MessageListener = (event: { source: unknown; data: unknown }) => void;

const mockRule: InterceptorRule = {
  id: 2,
  condition: { regexFilter: "api" },
  action: { type: "mock", body: "ok" },
};
const delayRule: InterceptorRule = {
  id: 3,
  condition: { regexFilter: "api" },
  action: { type: "delay", milliseconds: 50 },
};
const blockRule: InterceptorRule = {
  id: 1,
  condition: { regexFilter: "api" },
  action: { type: "block" },
};

describe("content bridge", () => {
  let listeners: Set<MessageListener>;
  let posts: unknown[];
  let windowFake: {
    location: { href: string };
    addEventListener: ReturnType<typeof vi.fn>;
    removeEventListener: ReturnType<typeof vi.fn>;
    postMessage: ReturnType<typeof vi.fn>;
  };
  let storedRules: InterceptorRule[];
  let storageGet: ReturnType<typeof vi.fn>;
  let sendMessage: ReturnType<typeof vi.fn>;
  let changedListener: (changes: unknown, areaName: string) => void;

  beforeEach(() => {
    vi.resetModules();
    listeners = new Set();
    posts = [];
    storedRules = [blockRule, mockRule, delayRule];
    storageGet = vi.fn(async () => ({ rules: storedRules }));
    sendMessage = vi.fn();
    changedListener = () => {
      throw new Error("storage listener not registered");
    };
    windowFake = {
      location: { href: "https://app.test/" },
      addEventListener: vi.fn((type: string, listener: MessageListener) => {
        if (type === "message") listeners.add(listener);
      }),
      removeEventListener: vi.fn((type: string, listener: MessageListener) => {
        if (type === "message") listeners.delete(listener);
      }),
      postMessage: vi.fn((message: unknown) => {
        posts.push(message);
      }),
    };
    vi.stubGlobal("window", windowFake);
    vi.stubGlobal("chrome", {
      storage: {
        local: { get: storageGet },
        onChanged: {
          addListener: vi.fn((listener: typeof changedListener) => {
            changedListener = listener;
          }),
        },
      },
      runtime: { sendMessage },
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function emitWindow(data: unknown, source: unknown = windowFake) {
    for (const listener of listeners) listener({ source, data });
  }

  it("sends only mock and delay rules to MAIN", async () => {
    await import("../src/content-bridge.iife");

    await vi.waitFor(() =>
      expect(posts).toContainEqual({
        type: "interceptor:rules",
        rules: [mockRule, delayRule],
      }),
    );
    expect(storageGet).toHaveBeenCalledWith("rules");
    expect(posts).not.toContainEqual(
      expect.objectContaining({ rules: [blockRule] }),
    );
  });

  it("pushes storage changes to MAIN", async () => {
    await import("../src/content-bridge.iife");
    const nextDelay = {
      ...delayRule,
      id: 4,
      action: { type: "delay", milliseconds: 75 },
    } as InterceptorRule;

    changedListener({ rules: { newValue: [blockRule, nextDelay] } }, "local");

    await vi.waitFor(() =>
      expect(posts).toContainEqual({
        type: "interceptor:rules",
        rules: [nextDelay],
      }),
    );
  });

  it("relays page captures to the background", async () => {
    await import("../src/content-bridge.iife");
    const capture = {
      url: "https://api.test/mock",
      method: "GET",
      headers: [],
      initiator: "https://app.test",
      resourceType: "xmlhttprequest",
      timestamp: 1000,
      appliedRules: [{ id: 2, type: "mock" }],
    };

    emitWindow({ type: "interceptor:capture", capture });

    expect(sendMessage).toHaveBeenCalledWith({
      type: "capture:page",
      capture,
    });
  });

  it("returns a background application acknowledgement to MAIN", async () => {
    sendMessage.mockResolvedValue({ type: "ack", notificationId: "notice-1" });
    await import("../src/content-bridge.iife");
    const application = {
      notificationId: "notice-1",
      url: "https://api.test/delay",
      method: "GET",
      initiator: "https://app.test",
      timestamp: 1000,
      appliedRules: [{ id: 3, type: "delay" }],
    };

    emitWindow({ type: "interceptor:application", application });

    await vi.waitFor(() =>
      expect(posts).toContainEqual({
        type: "interceptor:application-ack",
        notificationId: "notice-1",
      }),
    );
    expect(sendMessage).toHaveBeenCalledWith({
      type: "capture:page-application",
      application,
    });
  });

  it("relays application cancellation to the background", async () => {
    await import("../src/content-bridge.iife");

    emitWindow({
      type: "interceptor:application-cancel",
      notificationId: "cancel-1",
    });

    expect(sendMessage).toHaveBeenCalledWith({
      type: "capture:page-application-cancel",
      notificationId: "cancel-1",
    });
  });

  it("ignores messages from another window", async () => {
    await import("../src/content-bridge.iife");

    emitWindow({ type: "interceptor:capture", capture: {} }, {});

    expect(sendMessage).not.toHaveBeenCalled();
  });
});
