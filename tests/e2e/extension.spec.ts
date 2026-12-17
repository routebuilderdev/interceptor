import {
  chromium,
  expect,
  test,
  type BrowserContext,
  type Worker,
} from "@playwright/test";
import { execFileSync } from "node:child_process";
import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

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
    rmSync(profile, { recursive: true, force: true });
  }
});
