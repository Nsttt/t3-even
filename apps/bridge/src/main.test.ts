import { spawn, spawnSync } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { expect, it } from "vitest";
import { Device } from "./device.ts";

const args = ["src/main.ts", "--behind-proxy", "--port", "0"];

it("keeps the reverse proxy listener on loopback with enrollment required", async () => {
  const home = mkdtempSync(join(tmpdir(), "t3-even-"));
  const device = new Device(
    () => undefined,
    (state) => writeFileSync(join(home, "device.json"), JSON.stringify(state)),
  );
  const code = device.enroll();
  const child = spawn(process.execPath, args, {
    env: { ...process.env, T3_EVEN_HOME: home, T3_URL: "http://127.0.0.1:1" },
    timeout: 5000,
  });
  try {
    let base = "";
    for await (const line of createInterface({ input: child.stdout })) {
      const match = /^Even API on (127\.0\.0\.1:\d+)\.$/.exec(line);
      if (match) {
        base = "http://" + match[1];
        break;
      }
    }
    expect(base).toBeTruthy();
    expect((await fetch(base + "/")).status).toBe(404);
    expect((await fetch(base + "/api/inbox")).status).toBe(401);
    const pair = () => fetch(base + "/api/pair", { method: "POST", headers: { authorization: "Bearer " + code } });
    const { interactive } = await (await pair()).json();
    expect((await pair()).status).toBe(401);
    const headers = { authorization: "Bearer " + interactive };
    expect((await fetch(base + "/api/inbox", { headers })).status).toBe(200);
  } finally {
    child.kill();
    rmSync(home, { recursive: true, force: true });
  }
});

it("rejects conflicting gateway or listener flags", () => {
  for (const flags of [["--gateway", "certs"], ["--host", "0.0.0.0"], ["--dev"]]) {
    const result = spawnSync(process.execPath, [...args, ...flags], { timeout: 5000 });
    expect(result.status).toBe(1);
    expect(result.stderr.toString()).toMatch(/only listens on 127\.0\.0\.1|gateway cannot run Vite/);
  }
});

it("keeps Docker in enrolled API mode and requires an explicit T3 address", () => {
  for (const flags of [[], ["--allow-preview"], ["--behind-proxy"], ["--gateway", "certs"], ["--dev"]]) {
    const result = spawnSync(process.execPath, ["src/main.ts", "--container", ...flags], {
      env: { ...process.env, T3_URL: flags.length ? "http://127.0.0.1:1" : "" },
      timeout: 5000,
    });
    expect(result.status).toBe(1);
    expect(result.stderr.toString()).toMatch(/Set T3_URL|--container cannot use|gateway cannot run Vite/);
  }
});
