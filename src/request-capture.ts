import type {
  CapturedBody,
  CapturedHeader,
  CapturedRequest,
  PageApplication,
  PageCapture,
  PageSender,
  RequestHop,
} from "./capture-types";
import {
  matchRules,
  selectPageRules,
  type InterceptorRule,
  type RuleSummary,
} from "./rules";

interface CaptureDependencies {
  getRules(): Promise<readonly InterceptorRule[]>;
  emit(capture: CapturedRequest): Promise<void>;
}

interface RequestState {
  hops: RequestHop[];
  pending: Promise<void>;
  matchedRulesError?: string;
}

interface PendingApplication extends PageApplication {
  sender: PageSender;
}

const APPLICATION_TTL_MS = 30_000;

function base64(bytes: ArrayBuffer | number[]): string {
  const view = bytes instanceof ArrayBuffer ? new Uint8Array(bytes) : Uint8Array.from(bytes);
  let binary = "";
  for (let index = 0; index < view.length; index += 0x8000) {
    binary += String.fromCharCode(...view.subarray(index, index + 0x8000));
  }
  return btoa(binary);
}

function normalizeHeaders(
  headers: chrome.webRequest.HttpHeader[] = [],
): CapturedHeader[] {
  return headers.map((header) => ({
    name: header.name,
    ...(header.value === undefined ? {} : { value: header.value }),
    ...(header.binaryValue === undefined
      ? {}
      : { binaryValueBase64: base64(header.binaryValue) }),
  }));
}

function normalizeBody(
  body: chrome.webRequest.OnBeforeRequestDetails["requestBody"],
): CapturedBody | undefined {
  if (!body) return undefined;
  const normalized: CapturedBody = {};

  if (body.formData) {
    normalized.formData = Object.fromEntries(
      Object.entries(body.formData).map(([name, values]) => [
        name,
        values.map((value) =>
          typeof value === "string" ? value : { base64: base64(value) },
        ),
      ]),
    );
  }
  if (body.raw) {
    normalized.raw = body.raw.map((part) => ({
      ...(part.bytes === undefined
        ? {}
        : { bytesBase64: base64(part.bytes) }),
      ...(part.file === undefined ? {} : { file: part.file }),
    }));

    const chunks = body.raw
      .filter((part) => part.bytes !== undefined)
      .map((part) => new Uint8Array(part.bytes as ArrayBuffer));
    const length = chunks.reduce((total, chunk) => total + chunk.length, 0);
    if (length > 0) {
      const bytes = new Uint8Array(length);
      let offset = 0;
      for (const chunk of chunks) {
        bytes.set(chunk, offset);
        offset += chunk.length;
      }
      try {
        normalized.text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
      } catch {
        // Binary bodies remain available through base64 only.
      }
    }
  }
  if (body.error !== undefined) normalized.error = body.error;
  return Object.keys(normalized).length > 0 ? normalized : undefined;
}

function applicationKey(sender: PageSender, method: string, url: string): string {
  return `${sender.tabId}:${sender.frameId}:${method.toUpperCase()}:${url}`;
}

function uniqueRules(rules: RuleSummary[]): RuleSummary[] {
  const seen = new Set<string>();
  return rules.filter((rule) => {
    const key = `${rule.id}:${rule.type}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function createHop(
  details: chrome.webRequest.OnBeforeRequestDetails,
): RequestHop {
  return {
    url: details.url,
    method: details.method,
    headers: [],
    ...(details.requestBody === undefined
      ? {}
      : { body: normalizeBody(details.requestBody) }),
    tabId: details.tabId,
    frameId: details.frameId,
    ...(details.initiator === undefined ? {} : { initiator: details.initiator }),
    resourceType: details.type,
    timestamp: details.timeStamp,
    matchedRules: [],
    appliedRules: [],
  };
}

export function createRequestCapture({ getRules, emit }: CaptureDependencies) {
  const requests = new Map<string, RequestState>();
  const applications = new Map<string, PendingApplication[]>();

  function takeApplication(
    details: chrome.webRequest.OnBeforeRequestDetails,
  ): PendingApplication | undefined {
    const key = applicationKey(
      { tabId: details.tabId, frameId: details.frameId },
      details.method,
      details.url,
    );
    const queue = applications.get(key);
    if (!queue) return undefined;
    while (
      queue.length > 0 &&
      details.timeStamp - queue[0].timestamp > APPLICATION_TTL_MS
    ) {
      queue.shift();
    }
    const application = queue.shift();
    if (queue.length === 0) applications.delete(key);
    return application;
  }

  function onBeforeRequest(
    details: chrome.webRequest.OnBeforeRequestDetails,
  ): void {
    const hop = createHop(details);
    const application = takeApplication(details);
    hop.appliedRules = application?.appliedRules ?? [];
    if (hop.appliedRules.length > 0) hop.appliedRulesSource = "page";
    if (application?.body && (!hop.body || hop.body.error)) {
      hop.body = application.body;
    }
    const state = requests.get(details.requestId) ?? {
      hops: [],
      pending: Promise.resolve(),
    };
    state.hops.push(hop);
    requests.set(details.requestId, state);
    state.pending = state.pending.then(async () => {
      try {
        const rules = await getRules();
        hop.matchedRules = matchRules(rules, {
          url: details.url,
          method: details.method,
          type: details.type,
          ...(details.initiator === undefined
            ? {}
            : { initiator: details.initiator }),
        });
        if (hop.appliedRules.length > 0) {
          const { delay } = selectPageRules(rules, {
            url: details.url,
            method: details.method,
            type: details.type,
            ...(details.initiator === undefined
              ? {}
              : { initiator: details.initiator }),
          });
          hop.appliedRules = delay
            ? hop.appliedRules.filter(
                (rule) => rule.id === delay.id && rule.type === "delay",
              )
            : [];
        }
      } catch (error) {
        hop.matchedRules = [];
        state.matchedRulesError = errorMessage(error);
      }
    });
  }

  function onSendHeaders(
    details: chrome.webRequest.OnSendHeadersDetails,
  ): void {
    const hop = requests.get(details.requestId)?.hops.at(-1);
    if (hop) hop.headers = normalizeHeaders(details.requestHeaders);
  }

  async function finish(requestId: string, error?: string): Promise<void> {
    const state = requests.get(requestId);
    if (!state) return;
    requests.delete(requestId);
    await state.pending;

    const first = state.hops[0];
    const last = state.hops.at(-1) ?? first;
    if (!first) return;
    const matchedRules = uniqueRules(
      state.hops.flatMap((hop) => hop.matchedRules),
    );
    const appliedRules = uniqueRules(
      state.hops.flatMap((hop) => hop.appliedRules),
    );
    await emit({
      requestId,
      url: first.url,
      finalUrl: last.redirectUrl ?? last.url,
      method: first.method,
      headers: first.headers,
      ...(first.body === undefined ? {} : { body: first.body }),
      tabId: first.tabId,
      frameId: first.frameId,
      ...(first.initiator === undefined ? {} : { initiator: first.initiator }),
      resourceType: first.resourceType,
      timestamp: first.timestamp,
      hops: state.hops,
      matchedRules,
      appliedRules,
      ...(state.hops.some(
        (hop) => hop.appliedRulesSource === "page" && hop.appliedRules.length > 0,
      )
        ? { appliedRulesSource: "page" as const }
        : {}),
      ...(state.matchedRulesError === undefined
        ? {}
        : { matchedRulesError: state.matchedRulesError }),
      ...(error === undefined ? {} : { error }),
    });
  }

  async function onBeforeRedirect(
    details: chrome.webRequest.OnBeforeRedirectDetails,
  ): Promise<void> {
    const hop = requests.get(details.requestId)?.hops.at(-1);
    if (hop) hop.redirectUrl = details.redirectUrl;
    if (details.redirectUrl.startsWith("data:")) {
      await finish(details.requestId);
    }
  }

  async function onCompleted(
    details: chrome.webRequest.OnCompletedDetails,
  ): Promise<void> {
    await finish(details.requestId);
  }

  async function onErrorOccurred(
    details: chrome.webRequest.OnErrorOccurredDetails,
  ): Promise<void> {
    await finish(details.requestId, details.error);
  }

  function onPageApplication(
    value: PageApplication,
    sender: PageSender,
  ): void {
    const key = applicationKey(sender, value.method, value.url);
    const queue = applications.get(key) ?? [];
    queue.push({ ...value, sender });
    applications.set(key, queue);
  }

  function onPageApplicationCancel(
    notificationId: string,
    sender: PageSender,
  ): void {
    for (const [key, queue] of applications) {
      const remaining = queue.filter(
        (application) =>
          application.notificationId !== notificationId ||
          application.sender.tabId !== sender.tabId ||
          application.sender.frameId !== sender.frameId,
      );
      if (remaining.length === 0) applications.delete(key);
      else applications.set(key, remaining);
    }
  }

  async function onPageCapture(
    value: PageCapture,
    sender: PageSender,
  ): Promise<void> {
    let matchedRules: RuleSummary[] = [];
    let appliedRules = value.appliedRules;
    let matchedRulesError: string | undefined;
    try {
      const rules = await getRules();
      matchedRules = matchRules(rules, {
        url: value.url,
        method: value.method,
        type: value.resourceType,
        initiator: value.initiator,
      });
      const selected = selectPageRules(rules, {
        url: value.url,
        method: value.method,
        type: value.resourceType,
        initiator: value.initiator,
      });
      appliedRules = value.appliedRules.filter((rule) => {
        if (rule.type === "mock") return rule.id === selected.mock?.id;
        if (rule.type === "delay") return rule.id === selected.delay?.id;
        return false;
      });
    } catch (error) {
      appliedRules = [];
      matchedRulesError = errorMessage(error);
    }
    const hop: RequestHop = {
      ...value,
      tabId: sender.tabId,
      frameId: sender.frameId,
      matchedRules,
      appliedRules,
      ...(appliedRules.length > 0 ? { appliedRulesSource: "page" as const } : {}),
    };
    await emit({
      requestId: `page:${crypto.randomUUID()}`,
      url: value.url,
      finalUrl: value.url,
      method: value.method,
      headers: value.headers,
      ...(value.body === undefined ? {} : { body: value.body }),
      tabId: sender.tabId,
      frameId: sender.frameId,
      initiator: value.initiator,
      resourceType: value.resourceType,
      timestamp: value.timestamp,
      hops: [hop],
      matchedRules,
      appliedRules,
      ...(appliedRules.length > 0 ? { appliedRulesSource: "page" as const } : {}),
      ...(matchedRulesError === undefined ? {} : { matchedRulesError }),
    });
  }

  return {
    onBeforeRequest,
    onSendHeaders,
    onBeforeRedirect,
    onCompleted,
    onErrorOccurred,
    onPageApplication,
    onPageApplicationCancel,
    onPageCapture,
  };
}
