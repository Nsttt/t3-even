#!/usr/bin/env node
import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import qrcode from "qrcode-terminal";
import { Device } from "./device.ts";
import { createBridgeServer } from "./http.ts";
import { Inbox } from "./inbox.ts";
import { digest, Notifications, type NotificationState } from "./notifications.ts";
import { transcriberFromEnv } from "./speech.ts";
import { glassesKey, readJson, stateDir, writeJson } from "./store.ts";
import { T3Client } from "./t3.ts";

const { values } = parseArgs({
  options: {
    t3: { type: "string" },
    host: { type: "string" },
    port: { type: "string" },
    "public-host": { type: "string" },
    interval: { type: "string", default: "5" },
    dev: { type: "boolean", default: false },
    gateway: { type: "string" },
    "behind-proxy": { type: "boolean" },
    container: { type: "boolean" },
    "allow-preview": { type: "boolean" },
    "sign-in": { type: "boolean" },
    "no-browser": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(`t3-even: T3 Code inbox for Even Realities G2 glasses

Options:
  --t3 <url>            T3 environment origin (default: the local T3 server)
  --host <addr>         Address to listen on (default: 0.0.0.0)
  --port <n>            Port to listen on (default: 7373, container: 7374)
  --public-host <addr>  Address the phone uses for the QR code (default: default route)
  --interval <s>        Seconds between T3 polls (default: 5)
  --dev                 Serve the glasses app from Vite with hot reload
  --gateway <dir>       API only, with mutual TLS and device enrollment
  --behind-proxy        Enrolled API on 127.0.0.1 for a local HTTPS reverse proxy
  --container           Enrolled API for Docker, publish only on host loopback
  --allow-preview       Serve preview files behind a LAN-restricted gateway route
  --sign-in             Sign into T3 locally and exit without serving the inbox
  --no-browser          Print the T3 sign-in link instead of opening it

Voice prompts (optional, any OpenAI-compatible speech-to-text API):
  T3_EVEN_STT_URL       Base URL, e.g. https://api.openai.com/v1 or http://127.0.0.1:8000/v1
  T3_EVEN_STT_KEY       Bearer key, if the service needs one
  T3_EVEN_STT_MODEL     Model name (default: whisper-1)
  T3_EVEN_STT_LANGUAGE  ISO-639-1 hint such as en, if you always speak one language`);
  process.exit(0);
}

/** A desktop or `npx t3` server records where it listens; T3_URL or --t3 override it. */
function localT3Origin(): string {
  const runtimePath = join(process.env.T3CODE_HOME ?? join(homedir(), ".t3"), "userdata", "server-runtime.json");
  try {
    const runtime = JSON.parse(readFileSync(runtimePath, "utf8")) as { origin?: string };
    if (runtime.origin) return runtime.origin;
  } catch {}
  return "http://127.0.0.1:3773";
}

async function phoneReachableHost(): Promise<string> {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter((info) => info?.family === "IPv4" && !info.internal)
    .map((info) => info!.address);
  return (await defaultRouteAddress()) ?? addresses[0] ?? "127.0.0.1";
}

// Connecting a UDP socket picks the outgoing interface without sending a packet.
function defaultRouteAddress(): Promise<string | undefined> {
  return new Promise((resolve) => {
    const socket = createSocket("udp4");
    socket.on("error", () => {
      socket.close();
      resolve(undefined);
    });
    socket.connect(53, "1.1.1.1", () => {
      const { address } = socket.address();
      socket.close();
      resolve(address);
    });
  });
}

const target = values.t3 ?? process.env.T3_URL;
if (values.container && !target) throw new Error("Set T3_URL to the T3 server origin reachable from Docker.");
const origin = new URL(target ?? localT3Origin()).origin;
const port = Number(values.port ?? (values.container ? 7374 : 7373));
const certDir = values.gateway;
if (values.container && (certDir !== undefined || values["behind-proxy"] || values["allow-preview"])) {
  throw new Error("--container cannot use --gateway, --behind-proxy or --allow-preview.");
}
if (certDir === "") throw new Error("--gateway requires a certificate directory.");
if (values["behind-proxy"] && (certDir || (values.host && values.host !== "127.0.0.1"))) {
  throw new Error("--behind-proxy only listens on 127.0.0.1 and cannot use --gateway.");
}
const gateway = !!certDir || !!values["behind-proxy"] || !!values.container;
if (gateway && values.dev) throw new Error("The gateway cannot run Vite.");
const t3 = new T3Client(origin, {
  openBrowser: !values.container && !values["no-browser"],
  unattended: gateway && !values["sign-in"],
  containerCallback: values.container && values["sign-in"],
});
if (values["sign-in"]) {
  await t3.call("t3_project_list", { limit: 1 });
  await t3.close();
  console.log("T3 sign-in verified.");
  process.exit(0);
}
const transcriber = transcriberFromEnv();
const key = glassesKey();
const notifyUser = gateway ? undefined : process.env.T3_EVEN_NOTIFY_USER;
const queueFile = `notifications-${digest(JSON.stringify([origin, key, gateway ? "gateway" : notifyUser]))}.json`;
const notifications = new Notifications(readJson<NotificationState>(queueFile), (state) => writeJson(queueFile, state));
let lastCoverage = "";
const inbox = new Inbox(t3, Math.max(2, Number(values.interval)) * 1000, (source) => {
  const coverage = `T3 environments synced: ${source.online.size}, unavailable: ${source.offline.size}`;
  if (coverage !== lastCoverage) console.log(coverage);
  lastCoverage = coverage;
  notifications.sync(source);
});
const root = resolve(import.meta.dirname, "../../even");
const { server, use } = createBridgeServer({
  t3,
  inbox,
  key,
  notifications,
  device: gateway ? new Device() : undefined,
  allowPreview: values["allow-preview"],
  tls: certDir
    ? {
        cert: readFileSync(join(certDir, "bridge.crt")),
        key: readFileSync(join(certDir, "bridge.key")),
        ca: readFileSync(join(certDir, "proxy.crt")),
        requestCert: true,
        rejectUnauthorized: true,
        minVersion: "TLSv1.2",
      }
    : undefined,
  notifyUser,
  transcriber,
  traceNative: process.env.T3_EVEN_TRACE === "1",
  staticDir: join(root, "dist"),
});

if (values.dev) {
  const { createServer } = await import("vite");
  const vite = await createServer({ root, server: { middlewareMode: true, hmr: { server } }, appType: "spa" });
  use(vite.middlewares);
}

console.log(`Connecting to T3 at ${origin} (state in ${stateDir})`);
console.log(
  transcriber
    ? `Voice prompts transcribe on ${transcriber.destination}.`
    : "Voice prompts off. Set T3_EVEN_STT_URL to enable.",
);
if (!gateway) await t3.call("t3_project_list", { limit: 1 });
inbox.start();

const publicHost = gateway ? null : (values["public-host"] ?? (await phoneReachableHost()));
const host = values["behind-proxy"] ? "127.0.0.1" : (values.host ?? "0.0.0.0");
server.listen(port, host, () => {
  if (certDir) return console.log("Even API gateway listening with mutual TLS.");
  if (gateway) {
    const address = server.address();
    if (address && typeof address !== "string") console.log(`Even API on ${address.address}:${address.port}.`);
    return;
  }
  const url = `http://${publicHost}:${port}/?k=${key}`;
  console.log(`\nt3-even is serving the glasses app. Scan with the Even app (Even Hub → developer QR):\n  ${url}\n`);
  qrcode.generate(url, { small: true });
});

const shutdown = () => {
  inbox.stop();
  server.close();
  void t3.close().finally(() => process.exit(0));
};
process.on("SIGINT", shutdown);
process.on("SIGTERM", shutdown);
