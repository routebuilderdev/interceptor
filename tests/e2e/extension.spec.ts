import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Worker,
} from "@playwright/test";
import { execFileSync } from "node:child_process";
import { createServer, type Server } from "node:http";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { CapturedRequest } from "../../src/capture-types";
import type { InterceptorRule } from "../../src/rules";

process.env.PW_CHROMIUM_ATTACH_TO_OTHER = "1";

const root = fileURLToPath(new URL("../../", import.meta.url));
const extensionOrigin = JSON.parse(
  readFileSync(path.join(root, "manifest.template.json"), "utf8"),
).allowed_origins[0] as string;
const pinnedExtensionId = extensionOrigin.split("/")[2];

function extensionContextCount(worker: Worker, documentPath: string) {
  return worker.evaluate(async (path) => {
    const contexts = await chrome.runtime.getContexts({
      documentUrls: [chrome.runtime.getURL(path)],
    });
    return contexts.length;
  }, documentPath);
}

function databaseStores(worker: Worker) {
  return worker.evaluate(async () => {
    const databases = await indexedDB.databases();
    if (!databases.some((database) => database.name === "interceptor")) {
      return [];
    }

    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("interceptor");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
      request.onblocked = () => reject(new Error("IndexedDB open blocked"));
    });
    const stores = Array.from(database.objectStoreNames).sort();
    database.close();
    return stores;
  });
}

async function extensionServiceWorker(context: BrowserContext) {
  const [existingWorker] = context.serviceWorkers();
  return existingWorker ?? context.waitForEvent("serviceworker");
}

async function actionShortcut(worker: Worker) {
  const commands = await worker.evaluate(() => chrome.commands.getAll());
  return commands.find((command) => command.name === "_execute_action")
    ?.shortcut;
}

function seedShortcutRemap(profile: string): void {
  const preferencesPath = path.join(profile, "Default", "Preferences");
  const preferences = JSON.parse(readFileSync(preferencesPath, "utf8")) as {
    extensions?: {
      commands?: Record<string, unknown>;
      settings?: Record<string, { commands?: Record<string, unknown> }>;
    };
  };
  const extensions = (preferences.extensions ??= {});
  const commands = (extensions.commands ??= {});
  const settings = (extensions.settings ??= {});
  const extensionSettings = (settings[pinnedExtensionId] ??= {});

  commands["linux:Ctrl+Shift+Y"] = {
    command_name: "_execute_action",
    extension: pinnedExtensionId,
    global: false,
  };
  extensionSettings.commands = {
    _execute_action: {
      suggested_key: "Ctrl+Shift+I",
      was_assigned: true,
    },
  };
  writeFileSync(preferencesPath, JSON.stringify(preferences, null, 2));
}

test.skip(process.platform !== "linux", "Native-input smoke test requires Linux");

test("loads the extension and connects its panel, database, and native host", async () => {
  if (process.env.NATIVE_IDLE_SOAK === "1") test.setTimeout(11 * 60 * 1000);
  mkdirSync(path.join(root, ".test-results"), { recursive: true });
  const profile = mkdtempSync(
    path.join(root, ".test-results", "chromium-profile-"),
  );
  let context: BrowserContext | undefined;
  let fixtureServer: Server | undefined;
  let fixtureOrigin = "";
  const serverHits: Array<{
    path: string;
    method: string;
    body: string;
    headers: Record<string, string | string[] | undefined>;
  }> = [];

  const launch = () => {
    const extensionPath = path.join(root, "dist");
    return chromium.launchPersistentContext(profile, {
      ...(process.env.CHROMIUM_PATH
        ? { executablePath: process.env.CHROMIUM_PATH }
        : { channel: "chromium" as const }),
      headless: false,
      args: [
        `--disable-extensions-except=${extensionPath}`,
        `--load-extension=${extensionPath}`,
      ],
    });
  };

  try {
    fixtureServer = createServer((request, response) => {
      let body = "";
      request.setEncoding("utf8");
      request.on("data", (chunk) => {
        body += chunk;
      });
      request.on("end", () => {
        const pathName = new URL(request.url ?? "/", "http://fixture.test")
          .pathname;
        serverHits.push({
          path: pathName,
          method: request.method ?? "GET",
          body,
          headers: { ...request.headers },
        });
        if (pathName === "/fixture") {
          response.writeHead(200, { "content-type": "text/html" });
          response.end("<html><body>Interceptor fixture</body></html>");
          return;
        }
        if (pathName === "/echo") {
          response.writeHead(200, { "content-type": "application/json" });
          response.end(
            JSON.stringify({
              method: request.method,
              headers: request.headers,
              body,
            }),
          );
          return;
        }
        response.writeHead(200, { "content-type": "text/plain" });
        response.end(`${pathName} response`);
      });
    });
    await new Promise<void>((resolve) =>
      fixtureServer?.listen(0, "127.0.0.1", resolve),
    );
    const fixtureAddress = fixtureServer.address();
    if (!fixtureAddress || typeof fixtureAddress === "string") {
      throw new Error("Fixture server did not bind a port");
    }
    fixtureOrigin = `http://127.0.0.1:${fixtureAddress.port}`;

    const nativeDirectory = path.join(profile, "NativeMessagingHosts");
    mkdirSync(nativeDirectory, { recursive: true });
    const nativeManifest = JSON.parse(
      readFileSync(path.join(root, "manifest.template.json"), "utf8"),
    ) as { path: string };
    const hostBinary = path.join(
      root,
      ".tools",
      `interceptor-host${process.platform === "win32" ? ".exe" : ""}`,
    );
    const nativePidPath = path.join(profile, "native-host.pid");
    const nativeWrapper = path.join(profile, "native-host-wrapper.sh");
    writeFileSync(
      nativeWrapper,
      `#!/bin/sh\nprintf '%s\\n' "$$" > ${JSON.stringify(nativePidPath)}\nexec ${JSON.stringify(hostBinary)} "$@"\n`,
      { mode: 0o700 },
    );
    nativeManifest.path = nativeWrapper;
    writeFileSync(
      path.join(nativeDirectory, "com.interceptor.host.json"),
      JSON.stringify(nativeManifest, null, 2),
    );

    context = await launch();
    let serviceWorker = await extensionServiceWorker(context);
    let shortcut = await actionShortcut(serviceWorker);
    let accelerator = "ctrl+shift+i";

    if (shortcut !== "Ctrl+Shift+I") {
      const description =
        "Chromium reserved Ctrl+Shift+I for developer tools; using a user-configured Ctrl+Shift+Y binding in this disposable profile to exercise the same action.";
      test.info().annotations.push({ type: "shortcut-collision", description });
      console.warn(description);
      await context.close();
      context = undefined;
      seedShortcutRemap(profile);
      context = await launch();
      serviceWorker = await extensionServiceWorker(context);
      shortcut = await actionShortcut(serviceWorker);
      expect(shortcut).toBe("Ctrl+Shift+Y");
      accelerator = "ctrl+shift+y";
    }

    const activeContext = context;
    const browserErrors: string[] = [];
    activeContext.on("page", (page) => {
      page.on("pageerror", (error) => browserErrors.push(error.message));
    });
    serviceWorker.on("console", (message) => {
      if (message.type() === "error") browserErrors.push(message.text());
    });

    const extensionId = serviceWorker.url().split("/")[2];
    expect(extensionId).toBe(pinnedExtensionId);

    const page = await activeContext.newPage();
    await page.goto("about:blank");
    await page.bringToFront();
    const activeWindow = execFileSync("xdotool", ["getactivewindow"])
      .toString()
      .trim();
    execFileSync("xdotool", ["windowactivate", "--sync", activeWindow]);
    execFileSync("xdotool", ["key", "--clearmodifiers", accelerator]);

    await expect
      .poll(() => extensionContextCount(serviceWorker, "sidepanel.html"))
      .toBeGreaterThan(0);
    await expect
      .poll(() => extensionContextCount(serviceWorker, "offscreen.html"))
      .toBe(1);

    const panelUrl = `chrome-extension://${extensionId}/sidepanel.html`;
    await expect
      .poll(() =>
        activeContext.pages().some((candidate) => candidate.url() === panelUrl),
      )
      .toBe(true);
    const panelPage = activeContext
      .pages()
      .find((candidate) => candidate.url() === panelUrl);
    if (!panelPage) throw new Error("Side panel page was not exposed by Chromium");

    const capturesTab = panelPage.getByRole("tab", { name: "Captures" });
    await expect(capturesTab).toBeVisible();
    await expect(capturesTab).toHaveAttribute("aria-selected", "true");
    const rulesTab = panelPage.getByRole("tab", { name: "Rules" });
    await rulesTab.click();
    await expect(rulesTab).toHaveAttribute("aria-selected", "true");
    await expect(panelPage.getByRole("tabpanel")).toBeVisible();
    const settingsTab = panelPage.getByRole("tab", { name: "Settings" });
    await rulesTab.focus();
    await panelPage.keyboard.press("ArrowRight");
    await expect(settingsTab).toHaveAttribute("aria-selected", "true");
    await panelPage.keyboard.press("ArrowRight");
    await expect(capturesTab).toHaveAttribute("aria-selected", "true");
    await panelPage.screenshot({
      path: test.info().outputPath("sidepanel.png"),
    });

    await expect.poll(() => databaseStores(serviceWorker)).toEqual([
      "captures",
      "rules",
      "settings",
    ]);

    const nativeResponse = await panelPage.evaluate(() =>
      chrome.runtime.sendMessage({
        type: "native",
        payload: {
          type: "get_cookies",
          request_id: "smoke-1",
          url: "",
        },
      }),
    );
    expect(nativeResponse).toEqual({
      type: "error",
      request_id: "smoke-1",
      error: "get_cookies requires a URL",
    });

    const firstNativePid = Number(readFileSync(nativePidPath, "utf8"));
    process.kill(firstNativePid, "SIGTERM");
    await expect
      .poll(() => Number(readFileSync(nativePidPath, "utf8")))
      .not.toBe(firstNativePid);

    const reconnectedResponse = await panelPage.evaluate(() =>
      chrome.runtime.sendMessage({
        type: "native",
        payload: {
          type: "get_cookies",
          request_id: "smoke-reconnected",
          url: "",
        },
      }),
    );
    expect(reconnectedResponse).toEqual({
      type: "error",
      request_id: "smoke-reconnected",
      error: "get_cookies requires a URL",
    });

    const cdp = await activeContext.newCDPSession(page);
    const targets = await cdp.send("Target.getTargets");
    const workerTarget = targets.targetInfos.find(
      (target) =>
        target.type === "service_worker" && target.url === serviceWorker.url(),
    );
    if (!workerTarget) throw new Error("Extension worker target was not found");
    await cdp.send("Target.closeTarget", { targetId: workerTarget.targetId });

    const workerRecoveryResponse = await panelPage.evaluate(() =>
      chrome.runtime.sendMessage({
        type: "native",
        payload: {
          type: "get_cookies",
          request_id: "smoke-worker-restart",
          url: "",
        },
      }),
    );
    expect(workerRecoveryResponse).toEqual({
      type: "error",
      request_id: "smoke-worker-restart",
      error: "get_cookies requires a URL",
    });
    serviceWorker = await extensionServiceWorker(activeContext);
    await expect
      .poll(() => extensionContextCount(serviceWorker, "offscreen.html"))
      .toBe(1);

    await panelPage.evaluate(() => {
      const testWindow = window as unknown as {
        __t6aCaptures: CapturedRequest[];
      };
      testWindow.__t6aCaptures = [];
      chrome.runtime.onMessage.addListener((message) => {
        if (message.type === "capture:request") {
          testWindow.__t6aCaptures.push(message.capture as CapturedRequest);
        }
      });
    });
    const readCaptures = () =>
      panelPage.evaluate(() => {
        const testWindow = window as unknown as {
          __t6aCaptures?: CapturedRequest[];
        };
        return testWindow.__t6aCaptures ?? [];
      });
    const captureFor = async (url: string): Promise<CapturedRequest> => {
      await expect
        .poll(async () =>
          (await readCaptures()).some((capture) => capture.url === url),
        )
        .toBe(true);
      const capture = (await readCaptures()).find(
        (candidate) => candidate.url === url,
      );
      if (!capture) throw new Error(`No capture for ${url}`);
      return capture;
    };
    const addRule = async (rule: InterceptorRule) => {
      const response = await panelPage.evaluate(
        async (ruleValue) =>
          chrome.runtime.sendMessage({ type: "rules:add", rule: ruleValue }),
        rule,
      );
      expect(response).toMatchObject({ type: "rule", rule });
    };
    const makeRule = (
      id: number,
      pathSuffix: string,
      action: InterceptorRule["action"],
    ): InterceptorRule => ({
      id,
      condition: { regexFilter: `${pathSuffix}$` },
      action,
    });
    const rules: InterceptorRule[] = [
      makeRule(101, "/redirect-source", {
        type: "redirect",
        url: `${fixtureOrigin}/redirect-target`,
      }),
      makeRule(102, "/echo", {
        type: "modifyHeaders",
        requestHeaders: [
          { header: "x-interceptor", operation: "set", value: "modified" },
        ],
      }),
      makeRule(103, "/mock-fetch", {
        type: "mock",
        body: "{\"source\":\"fetch\"}",
        status: 201,
        statusText: "Created",
        headers: { "content-type": "application/json", "x-mock": "fetch" },
      }),
      makeRule(104, "/mock-xhr", {
        type: "mock",
        body: "{\"source\":\"xhr\"}",
        status: 202,
        headers: { "content-type": "application/json", "x-mock": "xhr" },
      }),
      makeRule(105, "/delay", { type: "delay", milliseconds: 100 }),
      makeRule(108, "/xhr-abort", { type: "delay", milliseconds: 500 }),
      makeRule(106, "/block", { type: "block" }),
      makeRule(107, "/map-source", {
        type: "mapLocal",
        url: `${fixtureOrigin}/map-target`,
      }),
    ];
    for (const rule of rules) await addRule(rule);

    const dynamicRuleIds = await serviceWorker.evaluate(async () => {
      const rules = await chrome.declarativeNetRequest.getDynamicRules();
      return rules.map((rule) => rule.id).sort((a, b) => a - b);
    });
    expect(dynamicRuleIds).toEqual([101, 102, 106, 107]);

    await page.addInitScript(() => {
      const testWindow = window as unknown as { __t6aReady?: boolean };
      testWindow.__t6aReady = false;
      window.addEventListener("message", (event) => {
        const data = event.data as { type?: string } | null;
        if (data?.type === "interceptor:ready") testWindow.__t6aReady = true;
      });
    });
    await page.goto(`${fixtureOrigin}/fixture`);
    await expect
      .poll(() =>
        page.evaluate(() => {
          const testWindow = window as unknown as { __t6aReady?: boolean };
          return testWindow.__t6aReady === true;
        }),
      )
      .toBe(true);

    const redirectText = await page.evaluate(async (url) => {
      const response = await fetch(url);
      return response.text();
    }, `${fixtureOrigin}/redirect-source`);
    expect(redirectText).toBe("/redirect-target response");
    const redirectCapture = await captureFor(`${fixtureOrigin}/redirect-source`);
    expect(redirectCapture.finalUrl).toBe(`${fixtureOrigin}/redirect-target`);
    expect(redirectCapture.hops.length).toBeGreaterThanOrEqual(2);
    expect(redirectCapture.matchedRules).toContainEqual({
      id: 101,
      type: "redirect",
    });
    expect(
      (await readCaptures()).filter(
        (capture) => capture.url === `${fixtureOrigin}/redirect-source`,
      ),
    ).toHaveLength(1);

    const echo = await page.evaluate(async (url) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json", "x-original": "yes" },
        body: "{\"hello\":\"world\"}",
      });
      return response.json() as Promise<{
        method: string;
        headers: Record<string, string>;
        body: string;
      }>;
    }, `${fixtureOrigin}/echo`);
    expect(echo.method).toBe("POST");
    expect(echo.headers["x-interceptor"]).toBe("modified");
    expect(echo.body).toBe("{\"hello\":\"world\"}");
    const modifiedCapture = await captureFor(`${fixtureOrigin}/echo`);
    expect(modifiedCapture).toMatchObject({
      url: `${fixtureOrigin}/echo`,
      finalUrl: `${fixtureOrigin}/echo`,
      method: "POST",
      tabId: expect.any(Number),
      frameId: 0,
      initiator: fixtureOrigin,
      resourceType: "xmlhttprequest",
      timestamp: expect.any(Number),
      requestId: expect.any(String),
      matchedRules: [{ id: 102, type: "modifyHeaders" }],
      appliedRules: [],
    });
    expect(modifiedCapture.tabId).toBeGreaterThan(0);
    expect(modifiedCapture.body?.text).toBe("{\"hello\":\"world\"}");
    expect(modifiedCapture.headers).toContainEqual({
      name: "x-interceptor",
      value: "modified",
    });

    const fetchMock = await page.evaluate(async (url) => {
      const response = await fetch(url, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{\"mock\":true}",
      });
      return {
        status: response.status,
        statusText: response.statusText,
        mockHeader: response.headers.get("x-mock"),
        body: await response.text(),
      };
    }, `${fixtureOrigin}/mock-fetch`);
    expect(fetchMock).toEqual({
      status: 201,
      statusText: "Created",
      mockHeader: "fetch",
      body: "{\"source\":\"fetch\"}",
    });
    const fetchMockCapture = await captureFor(`${fixtureOrigin}/mock-fetch`);
    expect(fetchMockCapture.body?.text).toBe("{\"mock\":true}");
    expect(fetchMockCapture.appliedRules).toContainEqual({
      id: 103,
      type: "mock",
    });
    expect(serverHits.filter((hit) => hit.path === "/mock-fetch")).toHaveLength(0);

    const xhrMock = await page.evaluate(
      (url) =>
        new Promise<{ status: number; body: string; mockHeader: string }>(
          (resolve, reject) => {
            const xhr = new XMLHttpRequest();
            xhr.open("POST", url);
            xhr.setRequestHeader("content-type", "application/json");
            xhr.onload = () => {
              resolve({
                status: xhr.status,
                body: xhr.responseText,
                mockHeader: xhr.getResponseHeader("x-mock") ?? "",
              });
            };
            xhr.onerror = () => reject(new Error("XHR failed"));
            xhr.send("{\"xhr\":true}");
          },
        ),
      `${fixtureOrigin}/mock-xhr`,
    );
    expect(xhrMock).toEqual({
      status: 202,
      body: "{\"source\":\"xhr\"}",
      mockHeader: "xhr",
    });
    const xhrMockCapture = await captureFor(`${fixtureOrigin}/mock-xhr`);
    expect(xhrMockCapture.body?.text).toBe("{\"xhr\":true}");
    expect(xhrMockCapture.appliedRules).toContainEqual({
      id: 104,
      type: "mock",
    });
    expect(serverHits.filter((hit) => hit.path === "/mock-xhr")).toHaveLength(0);

    const delayStarted = Date.now();
    const delayText = await page.evaluate(async (url) => {
      const response = await fetch(url);
      return response.text();
    }, `${fixtureOrigin}/delay`);
    expect(delayText).toBe("/delay response");
    expect(Date.now() - delayStarted).toBeGreaterThanOrEqual(75);
    const delayCapture = await captureFor(`${fixtureOrigin}/delay`);
    expect(delayCapture.appliedRules).toContainEqual({
      id: 105,
      type: "delay",
    });
    expect(serverHits.filter((hit) => hit.path === "/delay")).toHaveLength(1);

    const xhrAbortOutcome = await page.evaluate(async (url) => {
      return new Promise<string>((resolve) => {
        const xhr = new XMLHttpRequest();
        xhr.open("GET", url);
        xhr.onabort = () => resolve("aborted");
        xhr.onerror = () => resolve("error");
        xhr.onload = () => resolve("completed");
        setTimeout(() => xhr.abort(), 50);
        xhr.send();
      });
    }, `${fixtureOrigin}/xhr-abort`);
    expect(xhrAbortOutcome).toBe("aborted");
    await page.waitForTimeout(600);
    expect(serverHits.filter((hit) => hit.path === "/xhr-abort")).toHaveLength(0);
    expect(
      (await readCaptures()).filter(
        (capture) => capture.url === `${fixtureOrigin}/xhr-abort`,
      ),
    ).toHaveLength(0);

    const blockError = await page.evaluate(async (url) => {
      try {
        await fetch(url);
        return "";
      } catch (error) {
        return error instanceof Error ? error.message : String(error);
      }
    }, `${fixtureOrigin}/block`);
    expect(blockError).toContain("Failed to fetch");
    const blockCapture = await captureFor(`${fixtureOrigin}/block`);
    expect(blockCapture.error).toContain("BLOCKED");
    expect(blockCapture.matchedRules).toContainEqual({ id: 106, type: "block" });
    expect(serverHits.filter((hit) => hit.path === "/block")).toHaveLength(0);

    const mapText = await page.evaluate(async (url) => {
      const response = await fetch(url);
      return response.text();
    }, `${fixtureOrigin}/map-source`);
    expect(mapText).toBe("/map-target response");
    const mapCapture = await captureFor(`${fixtureOrigin}/map-source`);
    expect(mapCapture.finalUrl).toBe(`${fixtureOrigin}/map-target`);
    expect(mapCapture.matchedRules).toContainEqual({
      id: 107,
      type: "mapLocal",
    });

    if (process.env.NATIVE_IDLE_SOAK === "1") {
      const idleNativePid = Number(readFileSync(nativePidPath, "utf8"));
      await new Promise((resolve) => setTimeout(resolve, 600_000));
      expect(Number(readFileSync(nativePidPath, "utf8"))).toBe(idleNativePid);
      const idleResponse = await panelPage.evaluate(() =>
        chrome.runtime.sendMessage({
          type: "native",
          payload: {
            type: "get_cookies",
            request_id: "smoke-idle",
            url: "",
          },
        }),
      );
      expect(idleResponse).toEqual({
        type: "error",
        request_id: "smoke-idle",
        error: "get_cookies requires a URL",
      });
    }
    expect(browserErrors).toEqual([]);
  } finally {
    await context?.close();
    if (fixtureServer?.listening) {
      fixtureServer.closeAllConnections();
      await new Promise<void>((resolve, reject) =>
        fixtureServer?.close((error) => (error ? reject(error) : resolve())),
      );
    }
    rmSync(profile, { recursive: true, force: true });
  }
});
