import { execFileSync } from "node:child_process";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export default function globalSetup(): void {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const toolsDirectory = path.join(root, ".tools");
  const hostBinary = path.join(
    toolsDirectory,
    `interceptor-host${process.platform === "win32" ? ".exe" : ""}`,
  );

  mkdirSync(toolsDirectory, { recursive: true });
  execFileSync("go", ["build", "-o", hostBinary, "."], {
    cwd: root,
    stdio: "inherit",
  });
}
