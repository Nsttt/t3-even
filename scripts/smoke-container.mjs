import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";

// A disposable Compose project gets its own volume. No live T3 account is needed.
const project = "t3-even-test-" + randomUUID();
const docker = (...args) =>
  execFileSync("docker", args, {
    encoding: "utf8",
    env: { ...process.env, T3_URL: "http://127.0.0.1:1", T3_EVEN_IMAGE: process.argv[2] || "t3-even:test" },
  }).trim();
const compose = (...args) => docker("compose", "-f", "compose.yaml", "-p", project, ...args);
const api = "http://127.0.0.1:7374/api";
const inbox = (key) => fetch(api + "/inbox", { headers: key ? { authorization: "Bearer " + key } : {} });

async function start() {
  compose("up", "--pull", "never", "--force-recreate", "-d");
  assert.equal(compose("port", "bridge", "7374"), "127.0.0.1:7374");
  for (let attempt = 0; attempt < 50; attempt++) {
    const response = await inbox().catch(() => undefined);
    if (response) {
      assert.equal(response.status, 401);
      return;
    }
    await delay(200);
  }
  throw new Error("Bridge failed to start");
}

try {
  await start();
  assert.notEqual(compose("exec", "-T", "bridge", "id", "-u"), "0");
  const container = compose("ps", "-q", "bridge");
  const prompt = docker("exec", "-t", container, "node", "apps/bridge/scripts/device.ts", "pair");
  const code = prompt.match(/[A-F0-9]{20}/)?.[0];
  assert.ok(code, "Expected a one-time pairing code");
  const pair = () => fetch(api + "/pair", { method: "POST", headers: { authorization: "Bearer " + code } });
  const result = await pair();
  assert.equal(result.status, 200);
  const { interactive } = await result.json();
  assert.equal((await pair()).status, 401);
  assert.equal((await inbox(interactive)).status, 200);
  await start();
  assert.equal((await inbox(interactive)).status, 200);
  compose("exec", "-T", "bridge", "node", "apps/bridge/scripts/device.ts", "revoke");
  assert.equal((await inbox(interactive)).status, 401);
  console.log("Container passed enrollment, recreation and revocation checks.");
} finally {
  compose("down", "--volumes");
}
