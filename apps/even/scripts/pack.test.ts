import { execFileSync } from "node:child_process";
import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { expect, it } from "vitest";
import app from "../app.json" with { type: "json" };
import bridge from "../../bridge/package.json" with { type: "json" };
import root from "../../../package.json" with { type: "json" };

it("keeps the self-hosted bridge and Even Hub package on the same release", () => {
  expect(bridge.version).toBe(root.version);
  expect(app.version).toBe(root.version);
});

it("packages a clean store build after an isolated private build", { timeout: 60_000 }, () => {
  // Keep the fixture under the project so both Vite and Node resolve the installed dependencies.
  const fixture = mkdtempSync(".pack-test-");
  const cwd = join(fixture, "apps/even");
  const home = join(process.cwd(), cwd, "state");
  const json = (path: string) => JSON.parse(readFileSync(join(cwd, path), "utf8"));
  function pack(mode: string, origin: string, id: string, path = "") {
    execFileSync(process.execPath, ["scripts/pack.ts", mode], {
      cwd,
      env: {
        ...process.env,
        T3_EVEN_HOME: home,
        T3_EVEN_ORIGIN: origin,
        T3_EVEN_PACKAGE_ID: id,
        T3_EVEN_PATH: path,
        T3_EVEN_VOICE: mode === "private" ? "1" : "0",
      },
      stdio: "pipe",
    });
  }
  try {
    cpSync("../../.release-please-manifest.json", join(fixture, ".release-please-manifest.json"));
    for (const file of [
      "app.json",
      "package.json",
      "index.html",
      "public",
      "src",
      "vite.config.ts",
      "scripts/pack.ts",
    ]) {
      cpSync(file, join(cwd, file), { recursive: true });
    }
    expect(() => pack("store", "https://bridge.invalid", "org.example.ci")).toThrow(/T3_EVEN_ORIGIN/);
    expect(() => pack("store", "https://*.test", "org.example.ci")).toThrow(/T3_EVEN_ORIGIN/);
    expect(() => pack("store", "https://bridge.test", app.package_id)).toThrow(/T3_EVEN_PACKAGE_ID/);
    expect(existsSync(home)).toBe(false);

    pack("private", "https://private.test", "org.example.private", "/inbox");
    expect(readdirSync(join(home, "private"))).toEqual(["t3-even.ehpk"]);
    expect(json("app.generated.json").permissions).toContainEqual(expect.objectContaining({ name: "g2-microphone" }));
    const widget = "dist/widget/manifest.json";
    expect(json(widget).notify.endpoint).toBe("https://private.test/inbox/api/notifications");

    pack("store", "https://public.test", "org.example.public");
    expect(json("app.generated.json")).toMatchObject({
      package_id: "org.example.public",
      version: app.version,
      permissions: [{ name: "network", whitelist: ["https://public.test"] }],
    });
    expect(json(widget)).not.toHaveProperty("notify");
    expect(json(widget).data.request.url).toBe("https://public.test/api/widget");
    const file = readFileSync(join(cwd, `t3-even-${app.version}.ehpk`));
    expect(file.subarray(0, 4).toString()).toBe("EHPK");
  } finally {
    rmSync(fixture, { recursive: true, force: true });
  }
});
