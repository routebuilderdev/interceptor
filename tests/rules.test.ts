import { describe, expect, it, vi } from "vitest";
import {
  createRuleService,
  matchRules,
  selectPageRules,
  toDnrRule,
  validateRule,
  type InterceptorRule,
  type RequestMatchDetails,
  type RuleAction,
} from "../src/rules";

function makeRule(
  action: RuleAction,
  overrides: Partial<InterceptorRule> = {},
): InterceptorRule {
  return {
    id: 1,
    priority: 1,
    condition: { regexFilter: "^https://example\\.com/api" },
    action,
    ...overrides,
  };
}

function chromeDouble(initialRules: InterceptorRule[] = []) {
  let storedRules = initialRules;
  const storage = {
    get: vi.fn(async (_key: string) => ({ rules: storedRules })),
    set: vi.fn(async (items: Record<string, unknown>) => {
      storedRules = items.rules as InterceptorRule[];
    }),
  };
  const dnr = {
    isRegexSupported: vi.fn(
      async (): Promise<chrome.declarativeNetRequest.IsRegexSupportedResult> => ({
        isSupported: true,
      }),
    ),
    updateDynamicRules: vi.fn(async () => undefined),
  };
  return {
    storage,
    dnr,
    rules: () => storedRules,
  };
}

describe("rule validation and DNR translation", () => {
  it("translates redirect to a dynamic DNR rule", () => {
    const rule = makeRule({ type: "redirect", url: "https://target.test/out" });

    expect(toDnrRule(rule)).toEqual({
      id: 1,
      priority: 1,
      condition: { regexFilter: "^https://example\\.com/api" },
      action: { type: "redirect", redirect: { url: "https://target.test/out" } },
    });
  });

  it("translates mapLocal to a DNR redirect", () => {
    const rule = makeRule({ type: "mapLocal", url: "http://localhost:3000/out" });

    expect(toDnrRule(rule)?.action).toEqual({
      type: "redirect",
      redirect: { url: "http://localhost:3000/out" },
    });
  });

  it("translates block to DNR block", () => {
    expect(toDnrRule(makeRule({ type: "block" }))?.action).toEqual({
      type: "block",
    });
  });

  it("translates request and response header modifications", () => {
    const action: RuleAction = {
      type: "modifyHeaders",
      requestHeaders: [{ header: "x-request", operation: "set", value: "yes" }],
      responseHeaders: [{ header: "x-response", operation: "remove" }],
    };

    expect(toDnrRule(makeRule(action))?.action).toEqual(action);
  });

  it("does not translate page-owned mock or delay rules", () => {
    expect(
      toDnrRule(makeRule({ type: "mock", body: "{\"ok\":true}" })),
    ).toBeNull();
    expect(toDnrRule(makeRule({ type: "delay", milliseconds: 50 }))).toBeNull();
  });

  it("preserves a valid mock definition", () => {
    const rule = makeRule({
      type: "mock",
      body: "created",
      status: 201,
      statusText: "Created",
      headers: { "content-type": "text/plain" },
    });

    expect(validateRule(rule)).toEqual(rule);
  });

  it.each([0, 5000])("accepts a %i ms delay", (milliseconds) => {
    expect(validateRule(makeRule({ type: "delay", milliseconds }))).toEqual(
      makeRule({ type: "delay", milliseconds }),
    );
  });

  it.each([
    ["null input", null],
    ["zero rule ID", makeRule({ type: "block" }, { id: 0 })],
    ["fractional rule ID", makeRule({ type: "block" }, { id: 1.5 })],
    ["zero priority", makeRule({ type: "block" }, { priority: 0 })],
    [
      "empty regex",
      makeRule({ type: "block" }, { condition: { regexFilter: "" } }),
    ],
    [
      "non-ASCII regex",
      makeRule({ type: "block" }, { condition: { regexFilter: "é" } }),
    ],
    [
      "empty methods",
      makeRule(
        { type: "block" },
        { condition: { regexFilter: "api", requestMethods: [] } },
      ),
    ],
    [
      "empty resource types",
      makeRule(
        { type: "block" },
        { condition: { regexFilter: "api", resourceTypes: [] } },
      ),
    ],
    [
      "unsupported condition fields",
      makeRule(
        { type: "block" },
        {
          condition: {
            regexFilter: "api",
            initiatorDomains: ["example.com"],
          } as InterceptorRule["condition"],
        },
      ),
    ],
    [
      "unknown action",
      makeRule(
        { type: "block" },
        { action: { type: "other" } as unknown as RuleAction },
      ),
    ],
    ["non-HTTP redirect", makeRule({ type: "redirect", url: "file:///tmp/a" })],
    ["external mapLocal", makeRule({ type: "mapLocal", url: "http://example.com/a" })],
    ["HTTPS mapLocal", makeRule({ type: "mapLocal", url: "https://localhost/a" })],
    ["mock without body", { ...makeRule({ type: "block" }), action: { type: "mock" } }],
    ["mock status below range", makeRule({ type: "mock", body: "x", status: 199 })],
    ["mock status above range", makeRule({ type: "mock", body: "x", status: 600 })],
    ["negative delay", makeRule({ type: "delay", milliseconds: -1 })],
    ["fractional delay", makeRule({ type: "delay", milliseconds: 1.5 })],
    ["delay above cap", makeRule({ type: "delay", milliseconds: 5001 })],
  ])("rejects %s", (_name, value) => {
    expect(() => validateRule(value)).toThrow();
  });
});

describe("rule service", () => {
  it("registers and stores a DNR-backed rule", async () => {
    const chrome = chromeDouble();
    const service = createRuleService(chrome);
    const rule = makeRule({ type: "block" });

    await expect(service.addRule(rule)).resolves.toEqual(rule);
    expect(chrome.dnr.isRegexSupported).toHaveBeenCalledWith({
      regex: "^https://example\\.com/api",
    });
    expect(chrome.dnr.updateDynamicRules).toHaveBeenCalledWith({
      addRules: [toDnrRule(rule)],
    });
    expect(chrome.rules()).toEqual([rule]);
  });

  it("stores a page-owned mock without adding a dynamic DNR rule", async () => {
    const chrome = chromeDouble();
    const service = createRuleService(chrome);
    const rule = makeRule({ type: "mock", body: "ok" });

    await service.addRule(rule);

    expect(chrome.dnr.updateDynamicRules).not.toHaveBeenCalled();
    expect(chrome.rules()).toEqual([rule]);
  });

  it("rejects a duplicate ID without changing DNR or storage", async () => {
    const existing = makeRule({ type: "block" });
    const chrome = chromeDouble([existing]);
    const service = createRuleService(chrome);

    await expect(
      service.addRule(makeRule({ type: "redirect", url: "https://target.test" })),
    ).rejects.toThrow(/duplicate/i);
    expect(chrome.dnr.updateDynamicRules).not.toHaveBeenCalled();
    expect(chrome.rules()).toEqual([existing]);
  });

  it("rejects a regex Chrome does not support", async () => {
    const chrome = chromeDouble();
    chrome.dnr.isRegexSupported.mockResolvedValue({
      isSupported: false,
      reason: "syntaxError",
    });
    const service = createRuleService(chrome);

    await expect(service.addRule(makeRule({ type: "block" }))).rejects.toThrow(
      /regex/i,
    );
    expect(chrome.dnr.updateDynamicRules).not.toHaveBeenCalled();
    expect(chrome.rules()).toEqual([]);
  });

  it("rolls back a new dynamic rule when storage fails", async () => {
    const chrome = chromeDouble();
    chrome.storage.set.mockRejectedValue(new Error("storage full"));
    const service = createRuleService(chrome);

    await expect(service.addRule(makeRule({ type: "block" }))).rejects.toThrow(
      "storage full",
    );
    expect(chrome.dnr.updateDynamicRules).toHaveBeenNthCalledWith(2, {
      removeRuleIds: [1],
    });
    await expect(service.getRules()).resolves.toEqual([]);
  });

  it("keeps both rules when different IDs are added concurrently", async () => {
    const chrome = chromeDouble();
    const service = createRuleService(chrome);
    const first = makeRule({ type: "block" }, { id: 1 });
    const second = makeRule(
      { type: "redirect", url: "https://target.test" },
      { id: 2 },
    );

    await Promise.all([service.addRule(first), service.addRule(second)]);

    expect(chrome.rules()).toEqual([first, second]);
    expect(chrome.dnr.updateDynamicRules).toHaveBeenCalledWith({
      addRules: [toDnrRule(first)],
    });
    expect(chrome.dnr.updateDynamicRules).toHaveBeenCalledWith({
      addRules: [toDnrRule(second)],
    });
  });

  it("allows exactly one success when the same ID is added concurrently", async () => {
    const chrome = chromeDouble();
    const service = createRuleService(chrome);
    const first = makeRule({ type: "block" });
    const second = makeRule({ type: "redirect", url: "https://target.test" });

    const results = await Promise.allSettled([
      service.addRule(first),
      service.addRule(second),
    ]);

    expect(results.filter((result) => result.status === "fulfilled")).toHaveLength(1);
    expect(results.filter((result) => result.status === "rejected")).toHaveLength(1);
    expect(chrome.rules()).toHaveLength(1);
    expect(chrome.dnr.updateDynamicRules).toHaveBeenCalledTimes(1);
  });

  it("preserves a successful add when a concurrent add fails and later adds continue", async () => {
    const chrome = chromeDouble();
    const originalSet = chrome.storage.set.getMockImplementation();
    chrome.storage.set.mockImplementation(async (items) => {
      if ((items.rules as InterceptorRule[]).some((rule) => rule.id === 2)) {
        throw new Error("second add failed");
      }
      await originalSet?.(items);
    });
    const service = createRuleService(chrome);
    const first = makeRule({ type: "block" }, { id: 1 });
    const second = makeRule({ type: "block" }, { id: 2 });
    const third = makeRule({ type: "block" }, { id: 3 });

    const results = await Promise.allSettled([
      service.addRule(first),
      service.addRule(second),
    ]);
    expect(results[0].status).toBe("fulfilled");
    expect(results[1].status).toBe("rejected");
    await service.addRule(third);

    expect(chrome.rules()).toEqual([first, third]);
    expect(chrome.dnr.updateDynamicRules).toHaveBeenCalledWith({
      removeRuleIds: [2],
    });
    expect(chrome.dnr.updateDynamicRules).not.toHaveBeenCalledWith({
      removeRuleIds: [1],
    });
  });
});

describe("condition matching and page-rule precedence", () => {
  const details: RequestMatchDetails = {
    url: "https://example.com/api/users",
    method: "POST",
    type: "xmlhttprequest",
    initiator: "https://example.com",
  };

  it("matches regex, method, and resource type", () => {
    const rules = [
      makeRule({ type: "block" }),
      makeRule(
        { type: "delay", milliseconds: 10 },
        { id: 2, condition: { regexFilter: "api", requestMethods: ["get"] } },
      ),
      makeRule(
        { type: "mock", body: "no" },
        { id: 3, condition: { regexFilter: "api", resourceTypes: ["script"] } },
      ),
    ];

    expect(matchRules(rules, details)).toEqual([{ id: 1, type: "block" }]);
  });

  it("sorts matches and selects one mock and one delay by priority then ID", () => {
    const rules = [
      makeRule({ type: "delay", milliseconds: 10 }, { id: 10, priority: 1 }),
      makeRule({ type: "mock", body: "lower" }, { id: 1, priority: 2 }),
      makeRule({ type: "delay", milliseconds: 20 }, { id: 2, priority: 1 }),
      makeRule({ type: "mock", body: "highest" }, { id: 5, priority: 3 }),
    ];

    expect(matchRules(rules, details)).toEqual([
      { id: 5, type: "mock" },
      { id: 1, type: "mock" },
      { id: 2, type: "delay" },
      { id: 10, type: "delay" },
    ]);
    expect(selectPageRules(rules, details)).toEqual({
      mock: rules[3],
      delay: rules[2],
    });
  });
});
