import { createServer, type Server } from "node:http";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { installPageInterceptor } from "../src/page-interceptor";
import type { PageApplication, PageCapture } from "../src/capture-types";
import type { InterceptorRule, RuleAction } from "../src/rules";

const cleanups: Array<() => void | Promise<void>> = [];

function rule(action: RuleAction, id = 1, priority?: number): InterceptorRule {
  return {
    id,
    ...(priority === undefined ? {} : { priority }),
    condition: { regexFilter: "api.test|127\\.0\\.0\\.1" },
    action,
  };
}

async function loopback() {
  const hits: Array<{ url?: string; method?: string; time: number }> = [];
  const server: Server = createServer((request, response) => {
    hits.push({ url: request.url, method: request.method, time: Date.now() });
    response.writeHead(200, { "content-type": "text/plain" });
    response.end("real response");
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("No test port");
  const origin = `http://127.0.0.1:${address.port}`;
  cleanups.push(async () => {
    server.closeAllConnections();
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve())),
    );
  });
  return { origin, hits };
}

beforeEach(() => {
  vi.stubGlobal("location", { origin: "https://app.test" });
});

afterEach(async () => {
  while (cleanups.length > 0) await cleanups.pop()?.();
  vi.unstubAllGlobals();
});

describe("page interception", () => {
  it("mocks status, body, and headers and captures the full request", async () => {
    const captures: PageCapture[] = [];
    const interceptor = installPageInterceptor({
      emitCapture: (capture) => captures.push(capture),
      emitApplication: vi.fn(),
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([
      rule({
        type: "mock",
        body: "created",
        status: 201,
        statusText: "Created",
        headers: { "content-type": "text/plain", "x-mock": "yes" },
      }),
    ]);

    const response = await fetch("https://api.test/users", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{\"x\":1}",
    });

    expect(response.status).toBe(201);
    expect(response.statusText).toBe("Created");
    expect(response.headers.get("x-mock")).toBe("yes");
    expect(await response.text()).toBe("created");
    expect(captures).toHaveLength(1);
    expect(captures[0]).toMatchObject({
      url: "https://api.test/users",
      method: "POST",
      body: { text: "{\"x\":1}" },
      initiator: "https://app.test",
      resourceType: "xmlhttprequest",
      appliedRules: [{ id: 1, type: "mock" }],
    });
    expect(captures[0].headers).toContainEqual({
      name: "content-type",
      value: "application/json",
    });
  });

  it("preserves non-UTF-8 mock request bodies as base64", async () => {
    const captures: PageCapture[] = [];
    const interceptor = installPageInterceptor({
      emitCapture: (capture) => captures.push(capture),
      emitApplication: vi.fn(),
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([rule({ type: "mock", body: "ok" })]);

    await fetch("https://api.test/binary-mock", {
      method: "POST",
      body: Uint8Array.from([255, 254]),
    });

    expect(captures[0].body).toEqual({
      raw: [{ bytesBase64: "//4=" }],
    });
  });

  it("acknowledges a delay before the real request reaches the server", async () => {
    const { origin, hits } = await loopback();
    const applications: PageApplication[] = [];
    const interceptor = installPageInterceptor({
      emitCapture: vi.fn(),
      emitApplication: async (application) => {
        applications.push(application);
        expect(hits).toHaveLength(0);
        return true;
      },
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([rule({ type: "delay", milliseconds: 40 })]);
    const started = Date.now();

    const response = await fetch(`${origin}/delay`);

    expect(await response.text()).toBe("real response");
    expect(Date.now() - started).toBeGreaterThanOrEqual(25);
    expect(applications).toHaveLength(1);
    expect(applications[0].appliedRules).toEqual([{ id: 1, type: "delay" }]);
    expect(hits).toHaveLength(1);
  });

  it("acknowledges a page-body fallback before an ordinary POST continues", async () => {
    const { origin, hits } = await loopback();
    const applications: PageApplication[] = [];
    const interceptor = installPageInterceptor({
      emitCapture: vi.fn(),
      emitApplication: async (application) => {
        applications.push(application);
        expect(hits).toHaveLength(0);
        return true;
      },
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([]);

    const response = await fetch(`${origin}/body`, {
      method: "POST",
      body: "payload",
    });

    expect(await response.text()).toBe("real response");
    expect(applications).toHaveLength(1);
    expect(applications[0]).toMatchObject({
      url: `${origin}/body`,
      method: "POST",
      body: { text: "payload" },
      appliedRules: [],
    });
    expect(hits).toHaveLength(1);
  });

  it("preserves non-UTF-8 network fallback bodies as base64", async () => {
    const { origin } = await loopback();
    const applications: PageApplication[] = [];
    const interceptor = installPageInterceptor({
      emitCapture: vi.fn(),
      emitApplication: async (application) => {
        applications.push(application);
        return true;
      },
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([]);

    await fetch(`${origin}/binary-fallback`, {
      method: "POST",
      body: Uint8Array.from([255, 254]),
    });

    expect(applications[0].body).toEqual({
      raw: [{ bytesBase64: "//4=" }],
    });
  });

  it("applies delay before a mock and reports both applied rules", async () => {
    const captures: PageCapture[] = [];
    const emitApplication = vi.fn();
    const interceptor = installPageInterceptor({
      emitCapture: (capture) => captures.push(capture),
      emitApplication,
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([
      rule({ type: "mock", body: "mocked" }, 2, 2),
      rule({ type: "delay", milliseconds: 30 }, 3, 1),
    ]);
    const started = Date.now();

    const response = await fetch("https://api.test/combined");

    expect(await response.text()).toBe("mocked");
    expect(Date.now() - started).toBeGreaterThanOrEqual(20);
    expect(emitApplication).not.toHaveBeenCalled();
    expect(captures[0].appliedRules).toEqual([
      { id: 2, type: "mock" },
      { id: 3, type: "delay" },
    ]);
  });

  it("fails open when application acknowledgement times out", async () => {
    const { origin, hits } = await loopback();
    const interceptor = installPageInterceptor({
      emitCapture: vi.fn(),
      emitApplication: () => new Promise<boolean>(() => undefined),
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([rule({ type: "delay", milliseconds: 1 })]);
    const started = Date.now();

    const response = await fetch(`${origin}/timeout`);

    expect(await response.text()).toBe("real response");
    expect(Date.now() - started).toBeGreaterThanOrEqual(200);
    expect(hits).toHaveLength(1);
  });

  it("does not notify or send a delayed request after abortion", async () => {
    const { origin, hits } = await loopback();
    const emitApplication = vi.fn();
    const interceptor = installPageInterceptor({
      emitCapture: vi.fn(),
      emitApplication,
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([rule({ type: "delay", milliseconds: 100 })]);
    const controller = new AbortController();

    const pending = fetch(`${origin}/abort`, { signal: controller.signal });
    setTimeout(() => controller.abort(), 10);
    await expect(pending).rejects.toThrow();
    await new Promise((resolve) => setTimeout(resolve, 150));

    expect(hits).toHaveLength(0);
    expect(emitApplication).not.toHaveBeenCalled();
  });

  it("cancels a late application acknowledgement", async () => {
    const { origin } = await loopback();
    let notificationId = "";
    const cancelApplication = vi.fn(async () => undefined);
    const interceptor = installPageInterceptor({
      emitCapture: vi.fn(),
      emitApplication: (application) => {
        notificationId = application.notificationId;
        return new Promise<boolean>(() => undefined);
      },
      cancelApplication,
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([rule({ type: "delay", milliseconds: 1 })]);

    await fetch(`${origin}/late-ack`);

    expect(cancelApplication).toHaveBeenCalledWith(notificationId);
  });

  it("cancels an application when aborted while acknowledgement is pending", async () => {
    const { origin, hits } = await loopback();
    let notificationId = "";
    let resolveApplication: ((accepted: boolean) => void) | undefined;
    const cancelApplication = vi.fn(async () => undefined);
    const interceptor = installPageInterceptor({
      emitCapture: vi.fn(),
      emitApplication: (application) => {
        notificationId = application.notificationId;
        return new Promise<boolean>((resolve) => {
          resolveApplication = resolve;
        });
      },
      cancelApplication,
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules([rule({ type: "delay", milliseconds: 0 })]);
    const controller = new AbortController();

    const pending = fetch(`${origin}/abort-ack`, { signal: controller.signal });
    await vi.waitFor(() => expect(notificationId).not.toBe(""));
    controller.abort();
    await expect(pending).rejects.toThrow();
    resolveApplication?.(true);

    expect(cancelApplication).toHaveBeenCalledWith(notificationId);
    expect(hits).toHaveLength(0);
  });

  it("fails open when rule matching throws unexpectedly", async () => {
    const { origin, hits } = await loopback();
    const interceptor = installPageInterceptor({
      emitCapture: vi.fn(),
      emitApplication: vi.fn(),
    });
    cleanups.push(() => interceptor.dispose());
    interceptor.setRules(null as unknown as InterceptorRule[]);

    const response = await fetch(`${origin}/fail-open`);

    expect(await response.text()).toBe("real response");
    expect(hits).toHaveLength(1);
  });
});
