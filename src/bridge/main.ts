import { createSocket } from "node:dgram";
import { readFileSync } from "node:fs";
import { homedir, networkInterfaces } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import qrcode from "qrcode-terminal";
import { createBridgeServer } from "./http.ts";
import { Inbox } from "./inbox.ts";
import { glassesKey, stateDir } from "./store.ts";
import { T3Client } from "./t3.ts";

const { values } = parseArgs({
  options: {
    t3: { type: "string" },
    host: { type: "string", default: "0.0.0.0" },
    port: { type: "string", default: "7373" },
    "public-host": { type: "string" },
    interval: { type: "string", default: "5" },
    dev: { type: "boolean", default: false },
    "no-browser": { type: "boolean", default: false },
    help: { type: "boolean", short: "h", default: false },
  },
});

if (values.help) {
  console.log(`t3-even: T3 Code inbox for Even Realities G2 glasses

Options:
  --t3 <url>            T3 environment origin (default: the local T3 server)
  --host <addr>         Address to listen on (default: 0.0.0.0)
  --port <n>            Port to listen on (default: 7373)
  --public-host <addr>  Address the phone uses, for the QR code (default: tailnet, then LAN)
  --interval <s>        Seconds between T3 polls (default: 5)
  --dev                 Serve the glasses app from Vite with hot reload
  --no-browser          Print the T3 sign-in link instead of opening it`);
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

/**
 * Prefers a Tailscale (100.64.0.0/10) address so the phone can reach the bridge away from home,
 * then the default route's address; overlay networks like ZeroTier also use private ranges.
 */
async function phoneReachableHost(): Promise<string> {
  const addresses = Object.values(networkInterfaces())
    .flat()
    .filter((info) => info?.family === "IPv4" && !info.internal)
    .map((info) => info!.address);
  const tailnet = addresses.find((address) => {
    const [a, b] = address.split(".").map(Number);
    return a === 100 && b! >= 64 && b! <= 127;
  });
  return tailnet ?? (await defaultRouteAddress()) ?? addresses[0] ?? "127.0.0.1";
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

const origin = new URL(values.t3 ?? process.env.T3_URL ?? localT3Origin()).origin;
const port = Number(values.port);
const t3 = new T3Client(origin, { openBrowser: !values["no-browser"] });
const inbox = new Inbox(t3, Math.max(2, Number(values.interval)) * 1000);
const key = glassesKey();
const root = resolve(import.meta.dirname, "../..");
const { server, use } = createBridgeServer({ t3, inbox, key, staticDir: join(root, "dist") });

if (values.dev) {
  const { createServer } = await import("vite");
  const vite = await createServer({ root, server: { middlewareMode: true, hmr: { server } }, appType: "spa" });
  use(vite.middlewares);
}

console.log(`Connecting to T3 at ${origin} (state in ${stateDir})`);
await t3.call("t3_project_list", { limit: 1 });
inbox.start();

const publicHost = values["public-host"] ?? (await phoneReachableHost());
server.listen(port, values.host, () => {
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
