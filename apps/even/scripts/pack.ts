import { execFileSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "vite";
import { Device } from "@t3-even/bridge/device";
import { stateDir } from "@t3-even/bridge/store";
import pkg from "../package.json" with { type: "json" };
import app from "../app.json" with { type: "json" };
import versions from "../../../.release-please-manifest.json" with { type: "json" };

const mode = process.argv[2];
if (mode !== "private" && mode !== "store") throw new Error("Expected private or store.");
const id = process.env.T3_EVEN_PACKAGE_ID;
if (!id || id === app.package_id || !/^[a-z][a-z0-9]*(\.[a-z][a-z0-9]*)+$/.test(id)) {
  throw new Error("Set T3_EVEN_PACKAGE_ID to your registered Even Hub package ID.");
}
if (!process.env.T3_EVEN_ORIGIN || new URL(process.env.T3_EVEN_ORIGIN).hostname.endsWith(".invalid")) {
  throw new Error("Set T3_EVEN_ORIGIN to your bridge's HTTPS origin.");
}
if (pkg.version !== app.version || pkg.version !== versions["."] || !/^\d+\.\d+\.\d+$/.test(app.version)) {
  throw new Error("Release Please, package.json and app.json must agree on a stable x.y.z version.");
}
const sdk = pkg.dependencies["@evenrealities/even_hub_sdk"];
if (app.min_sdk_version !== sdk) throw new Error("Update min_sdk_version to match the installed SDK.");

function pack(dir: string, output: string) {
  const cli = fileURLToPath(import.meta.resolve("@evenrealities/evenhub-cli/main.js"));
  execFileSync(process.execPath, [cli, "pack", "app.generated.json", dir, "--sdk-ver", sdk, "-o", output], {
    stdio: mode === "private" ? "pipe" : "inherit",
  });
}

if (mode === "private") process.umask(0o077);
await build({ mode });
const manifestPath = "widget/manifest.json";
const widget = JSON.parse(readFileSync(join("dist", manifestPath), "utf8"));
if (mode === "store") {
  if ("notify" in widget) throw new Error("Store packages cannot contain a private notification endpoint.");
  pack("dist", `t3-even-${app.version}.ehpk`);
} else {
  // Never stamp dist: that directory may also be served for QR preview.
  const target = join(stateDir, "private");
  mkdirSync(target, { recursive: true, mode: 0o700 });
  const stage = mkdtempSync(join(target, "bundle-"));
  const output = join(target, "t3-even.ehpk");
  try {
    cpSync("dist", stage, { recursive: true });
    const endpoint = new URL(widget.notify.endpoint);
    endpoint.searchParams.set("channel", new Device().channel());
    widget.notify.endpoint = endpoint.href;
    writeFileSync(join(stage, manifestPath), JSON.stringify(widget), { mode: 0o600 });
    pack(stage, output);
  } catch {
    throw new Error("Private pack failed. Check the Even CLI and the unpersonalized build.");
  } finally {
    rmSync(stage, { recursive: true, force: true });
  }
  console.log("Private package saved to", output);
}
