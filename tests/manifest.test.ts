import { createHash, createPublicKey } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

function readJson(path: string) {
  return JSON.parse(readFileSync(new URL(path, import.meta.url), "utf8"));
}

describe("extension manifest", () => {
  it("declares the required MV3 contracts and pins the native host to its stable ID", () => {
    const manifest = readJson("../manifest.json");

    expect(manifest.manifest_version).toBe(3);
    expect(manifest.minimum_chrome_version).toBe("116");
    expect(manifest.permissions).toEqual([
      "cookies",
      "declarativeNetRequest",
      "webRequest",
      "offscreen",
      "sidePanel",
      "storage",
      "activeTab",
      "scripting",
      "nativeMessaging",
    ]);
    expect(manifest.host_permissions).toEqual(["<all_urls>"]);
    expect(manifest.background).toEqual({
      service_worker: "src/background.ts",
      type: "module",
    });
    expect(manifest.side_panel).toEqual({ default_path: "sidepanel.html" });
    expect(manifest.content_scripts).toEqual([
      {
        matches: ["http://*/*", "https://*/*"],
        js: ["src/content-bridge.iife.ts"],
        run_at: "document_start",
        all_frames: true,
        world: "ISOLATED",
      },
      {
        matches: ["http://*/*", "https://*/*"],
        js: ["src/page-main.iife.ts"],
        run_at: "document_start",
        all_frames: true,
        world: "MAIN",
      },
    ]);
    expect(manifest.commands._execute_action.suggested_key.default).toBe(
      "Ctrl+Shift+I",
    );

    const publicKey = createPublicKey({
      key: Buffer.from(manifest.key, "base64"),
      format: "der",
      type: "spki",
    });
    expect(publicKey.asymmetricKeyType).toBe("rsa");
    expect(publicKey.asymmetricKeyDetails?.modulusLength).toBe(2048);

    const digest = createHash("sha256")
      .update(Buffer.from(manifest.key, "base64"))
      .digest();
    const extensionId = Array.from(digest.subarray(0, 16), (byte) =>
      String.fromCharCode(97 + (byte >> 4)) +
      String.fromCharCode(97 + (byte & 15)),
    ).join("");
    const nativeManifest = readJson("../manifest.template.json");

    expect(nativeManifest.allowed_origins).toEqual([
      `chrome-extension://${extensionId}/`,
    ]);
  });
});
