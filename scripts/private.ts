import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { Device } from "../src/bridge/device.ts";
import { stateDir } from "../src/bridge/store.ts";

if (!process.env.T3_EVEN_ORIGIN || !process.env.T3_EVEN_PATH) {
  throw new Error("Set T3_EVEN_ORIGIN and T3_EVEN_PATH for a personal gateway build.");
}
// Never stamp dist: that directory may also be served for QR preview.
process.umask(0o077);
const target = join(stateDir, "private");
mkdirSync(target, { recursive: true, mode: 0o700 });
const stage = mkdtempSync(join(target, "bundle-"));
const output = join(target, "t3-even.ehpk");
try {
  cpSync("dist", stage, { recursive: true });
  const path = join(stage, "widget/manifest.json");
  const manifest = JSON.parse(readFileSync(path, "utf8"));
  const endpoint = new URL(manifest.notify.endpoint);
  endpoint.searchParams.set("channel", new Device().channel());
  manifest.notify.endpoint = endpoint.href;
  writeFileSync(path, JSON.stringify(manifest), { mode: 0o600 });
  execFileSync(
    "pnpm",
    [
      "--package=@evenrealities/evenhub-cli@0.3.1",
      "dlx",
      "evenhub",
      "pack",
      "app.generated.json",
      stage,
      "--sdk-ver",
      "0.0.16",
      "-o",
      output,
    ],
    { stdio: "pipe" },
  );
} catch {
  throw new Error("Private pack failed. Check the Even CLI and the unpersonalized build.");
} finally {
  // Clear the private manifest before recycling the temporary directory.
  writeFileSync(join(stage, "widget/manifest.json"), "{}");
  execFileSync("trash", [stage]);
}
console.log("Personal package saved to", output);
