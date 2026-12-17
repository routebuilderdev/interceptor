export type RuleCondition = Required<
  Pick<chrome.declarativeNetRequest.RuleCondition, "regexFilter">
> &
  Pick<
    chrome.declarativeNetRequest.RuleCondition,
    "requestMethods" | "resourceTypes"
  >;

export type RuleAction =
  | { type: "redirect"; url: string }
  | { type: "mapLocal"; url: string }
  | { type: "block" }
  | {
      type: "modifyHeaders";
      requestHeaders?: chrome.declarativeNetRequest.ModifyHeaderInfo[];
      responseHeaders?: chrome.declarativeNetRequest.ModifyHeaderInfo[];
    }
  | {
      type: "mock";
      body: string;
      status?: number;
      statusText?: string;
      headers?: Record<string, string>;
    }
  | { type: "delay"; milliseconds: number };

export interface InterceptorRule {
  id: number;
  priority?: number;
  condition: RuleCondition;
  action: RuleAction;
}

export type MockRule = Omit<InterceptorRule, "action"> & {
  action: Extract<RuleAction, { type: "mock" }>;
};
export type DelayRule = Omit<InterceptorRule, "action"> & {
  action: Extract<RuleAction, { type: "delay" }>;
};

export interface RuleSummary {
  id: number;
  type: RuleAction["type"];
}

export interface RequestMatchDetails {
  url: string;
  method: string;
  type: `${chrome.declarativeNetRequest.ResourceType}`;
  initiator?: string;
}

interface RuleStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

interface RuleDnr {
  isRegexSupported(
    options: chrome.declarativeNetRequest.RegexOptions,
  ): Promise<chrome.declarativeNetRequest.IsRegexSupportedResult>;
  updateDynamicRules(
    options: chrome.declarativeNetRequest.UpdateRuleOptions,
  ): Promise<void>;
}

interface RuleServiceDependencies {
  storage: RuleStorage;
  dnr: RuleDnr;
}

const REQUEST_METHODS = new Set([
  "connect",
  "delete",
  "get",
  "head",
  "options",
  "patch",
  "post",
  "put",
  "other",
]);
const RESOURCE_TYPES = new Set([
  "main_frame",
  "sub_frame",
  "stylesheet",
  "script",
  "image",
  "font",
  "object",
  "xmlhttprequest",
  "ping",
  "csp_report",
  "media",
  "websocket",
  "webtransport",
  "webbundle",
  "other",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

function requirePositiveInteger(value: unknown, name: string): void {
  if (!Number.isInteger(value) || (value as number) < 1) {
    throw new Error(`${name} must be a positive integer`);
  }
}

function validateCondition(value: unknown): void {
  if (!isRecord(value) || typeof value.regexFilter !== "string") {
    throw new Error("Rule condition requires regexFilter");
  }
  const supportedKeys = new Set([
    "regexFilter",
    "requestMethods",
    "resourceTypes",
  ]);
  if (Object.keys(value).some((key) => !supportedKeys.has(key))) {
    throw new Error("Rule condition contains unsupported fields");
  }
  if (
    value.regexFilter.length === 0 ||
    !/^[\x00-\x7f]+$/.test(value.regexFilter)
  ) {
    throw new Error("regexFilter must be nonempty ASCII");
  }
  new RegExp(value.regexFilter);

  if (value.requestMethods !== undefined) {
    if (
      !Array.isArray(value.requestMethods) ||
      value.requestMethods.length === 0 ||
      !value.requestMethods.every(
        (method) => typeof method === "string" && REQUEST_METHODS.has(method),
      )
    ) {
      throw new Error("requestMethods must be a nonempty DNR method list");
    }
  }
  if (value.resourceTypes !== undefined) {
    if (
      !Array.isArray(value.resourceTypes) ||
      value.resourceTypes.length === 0 ||
      !value.resourceTypes.every(
        (type) => typeof type === "string" && RESOURCE_TYPES.has(type),
      )
    ) {
      throw new Error("resourceTypes must be a nonempty DNR resource-type list");
    }
  }
}

function validateUrl(value: unknown, action: "redirect" | "mapLocal"): void {
  if (typeof value !== "string") throw new Error(`${action} requires a URL`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${action} URL is invalid`);
  }
  if (action === "redirect") {
    if (url.protocol !== "http:" && url.protocol !== "https:") {
      throw new Error("redirect URL must use HTTP(S)");
    }
    return;
  }
  if (
    url.protocol !== "http:" ||
    !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  ) {
    throw new Error("mapLocal URL must use HTTP on a loopback host");
  }
}

function validateHeaderOperations(value: unknown, name: string): void {
  if (!Array.isArray(value)) throw new Error(`${name} must be an array`);
  for (const operation of value) {
    if (
      !isRecord(operation) ||
      typeof operation.header !== "string" ||
      operation.header.length === 0 ||
      !["set", "append", "remove"].includes(String(operation.operation))
    ) {
      throw new Error(`${name} contains an invalid operation`);
    }
    if (
      operation.operation !== "remove" &&
      typeof operation.value !== "string"
    ) {
      throw new Error(`${name} set/append requires a value`);
    }
  }
}

function validateAction(value: unknown): void {
  if (!isRecord(value) || typeof value.type !== "string") {
    throw new Error("Rule action is invalid");
  }
  switch (value.type) {
    case "block":
      return;
    case "redirect":
    case "mapLocal":
      validateUrl(value.url, value.type);
      return;
    case "modifyHeaders": {
      if (value.requestHeaders === undefined && value.responseHeaders === undefined) {
        throw new Error("modifyHeaders requires requestHeaders or responseHeaders");
      }
      if (value.requestHeaders !== undefined) {
        validateHeaderOperations(value.requestHeaders, "requestHeaders");
      }
      if (value.responseHeaders !== undefined) {
        validateHeaderOperations(value.responseHeaders, "responseHeaders");
      }
      return;
    }
    case "mock":
      if (typeof value.body !== "string") throw new Error("mock requires a body");
      if (
        value.status !== undefined &&
        (!Number.isInteger(value.status) ||
          (value.status as number) < 200 ||
          (value.status as number) > 599)
      ) {
        throw new Error("mock status must be an integer from 200 through 599");
      }
      if (value.statusText !== undefined && typeof value.statusText !== "string") {
        throw new Error("mock statusText must be a string");
      }
      if (
        value.headers !== undefined &&
        (!isRecord(value.headers) ||
          !Object.values(value.headers).every((header) => typeof header === "string"))
      ) {
        throw new Error("mock headers must contain string values");
      }
      return;
    case "delay":
      if (
        !Number.isInteger(value.milliseconds) ||
        (value.milliseconds as number) < 0 ||
        (value.milliseconds as number) > 5000
      ) {
        throw new Error("delay must be an integer from 0 through 5000 ms");
      }
      return;
    default:
      throw new Error(`Unsupported rule action ${value.type}`);
  }
}

export function validateRule(value: unknown): InterceptorRule {
  if (!isRecord(value)) throw new Error("Rule must be an object");
  requirePositiveInteger(value.id, "Rule ID");
  if (value.priority !== undefined) requirePositiveInteger(value.priority, "Rule priority");
  validateCondition(value.condition);
  validateAction(value.action);
  return value as unknown as InterceptorRule;
}

export function toDnrRule(
  rule: InterceptorRule,
): chrome.declarativeNetRequest.Rule | null {
  const base = {
    id: rule.id,
    ...(rule.priority === undefined ? {} : { priority: rule.priority }),
    condition: { ...rule.condition },
  };
  switch (rule.action.type) {
    case "redirect":
    case "mapLocal":
      return {
        ...base,
        action: { type: "redirect", redirect: { url: rule.action.url } },
      };
    case "block":
      return { ...base, action: { type: "block" } };
    case "modifyHeaders":
      return {
        ...base,
        action: {
          type: "modifyHeaders",
          ...(rule.action.requestHeaders === undefined
            ? {}
            : { requestHeaders: rule.action.requestHeaders }),
          ...(rule.action.responseHeaders === undefined
            ? {}
            : { responseHeaders: rule.action.responseHeaders }),
        },
      };
    case "mock":
    case "delay":
      return null;
  }
}

function compareRules(a: InterceptorRule, b: InterceptorRule): number {
  return (b.priority ?? 1) - (a.priority ?? 1) || a.id - b.id;
}

function matchingRules(
  rules: readonly InterceptorRule[],
  details: RequestMatchDetails,
): InterceptorRule[] {
  return rules
    .filter((rule) => {
      try {
        if (!new RegExp(rule.condition.regexFilter).test(details.url)) return false;
      } catch {
        return false;
      }
      if (
        rule.condition.requestMethods &&
        !rule.condition.requestMethods.includes(
          details.method.toLowerCase() as chrome.declarativeNetRequest.RequestMethod,
        )
      ) {
        return false;
      }
      return (
        !rule.condition.resourceTypes ||
        rule.condition.resourceTypes.includes(details.type)
      );
    })
    .sort(compareRules);
}

export function matchRules(
  rules: readonly InterceptorRule[],
  details: RequestMatchDetails,
): RuleSummary[] {
  return matchingRules(rules, details).map((rule) => ({
    id: rule.id,
    type: rule.action.type,
  }));
}

export function selectPageRules(
  rules: readonly InterceptorRule[],
  details: RequestMatchDetails,
): { mock?: MockRule; delay?: DelayRule } {
  const matches = matchingRules(rules, details);
  return {
    mock: matches.find((rule): rule is MockRule => rule.action.type === "mock"),
    delay: matches.find((rule): rule is DelayRule => rule.action.type === "delay"),
  };
}

export function createRuleService({ storage, dnr }: RuleServiceDependencies) {
  let cachedRules: InterceptorRule[] | undefined;

  async function getRules(): Promise<readonly InterceptorRule[]> {
    if (cachedRules === undefined) {
      const result = await storage.get("rules");
      cachedRules = Array.isArray(result.rules)
        ? result.rules.map(validateRule)
        : [];
    }
    return cachedRules;
  }

  async function addRuleSerialized(value: unknown): Promise<InterceptorRule> {
    const rule = validateRule(value);
    const rules = await getRules();
    if (rules.some((existing) => existing.id === rule.id)) {
      throw new Error(`Duplicate rule ID ${rule.id}`);
    }

    const regex = await dnr.isRegexSupported({
      regex: rule.condition.regexFilter,
    });
    if (!regex.isSupported) {
      throw new Error(`Unsupported regex: ${regex.reason ?? "unknown reason"}`);
    }

    const dnrRule = toDnrRule(rule);
    if (dnrRule) await dnr.updateDynamicRules({ addRules: [dnrRule] });

    try {
      await storage.set({ rules: [...rules, rule] });
    } catch (error) {
      if (dnrRule) {
        try {
          await dnr.updateDynamicRules({ removeRuleIds: [rule.id] });
        } catch {
          // Best-effort rollback; preserve the original storage error.
        }
      }
      throw error;
    }

    cachedRules = [...rules, rule];
    return rule;
  }

  let operation = Promise.resolve();
  function addRule(value: unknown): Promise<InterceptorRule> {
    const result = operation.then(() => addRuleSerialized(value));
    operation = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  }

  return { getRules, addRule };
}
