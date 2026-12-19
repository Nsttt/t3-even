// Renders the glasses app in the Even Hub simulator against made-up threads and saves
// README screenshots to docs/. Nothing here talks to a real T3. Needs ImageMagick (`magick`).
import { execFileSync, spawn } from "node:child_process";
import { mkdir, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { createServer } from "node:net";
import type { AddressInfo } from "node:net";
import { join, resolve } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { createBridgeServer } from "@t3-even/bridge/http";
import { Inbox } from "@t3-even/bridge/inbox";
import type { T3Client } from "@t3-even/bridge/t3";

const root = resolve(import.meta.dirname, "..");
const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();

const projects = [
  { id: "web", title: "storefront" },
  { id: "api", title: "billing-api" },
];
const threads: Record<string, Array<Record<string, unknown>>> = {
  web: [
    { threadId: "cache", title: "Cache product images", status: "waiting", updatedAt: ago(2), itemCount: 40 },
    { threadId: "flaky", title: "Fix flaky checkout test", status: "failed", updatedAt: ago(9), itemCount: 80 },
    { threadId: "dark", title: "Dark mode for settings", status: "running", updatedAt: ago(1), itemCount: 30 },
  ],
  api: [
    { threadId: "migrate", title: "Run invoice migration", status: "waiting", updatedAt: ago(4), itemCount: 25 },
    { threadId: "notes", title: "Release notes for v2.3", status: "completed", updatedAt: ago(6), itemCount: 12 },
  ],
};
const transcripts: Record<string, { prompt: string; reply: string }> = {
  cache: {
    prompt: "Product pages are slow on mobile. Cache the resized images.",
    reply: "Resizing happens on every request. I can cache the output, but I need to know where it should live.",
  },
  notes: {
    prompt: "Write the release notes for v2.3 from the merged PRs.",
    reply:
      "Done. The notes are in CHANGELOG.md under v2.3.\n\nHighlights: invoices can now be paid in parts, failed card payments retry for three days instead of one, and the PDF export no longer cuts long line items.\n\nI left out two internal refactors since customers won't notice them.",
  },
};

const t3 = {
  features: async () => ({ links: false, allProjects: false, pendingRequest: false }),
  call: async (name: string, args: Record<string, unknown> = {}) => {
    const threadId = args.threadId as string;
    switch (name) {
      case "t3_project_list":
        return { projects, nextCursor: null };
      case "t3_thread_list":
        return { threads: threads[args.projectId as string] ?? [] };
      case "t3_pending_request_list":
        return { requestIds: threadId === "cache" ? ["r1"] : [] };
      case "t3_pending_request_read":
        return {
          requestId: "r1",
          questions: [
            {
              id: "store",
              header: "Image cache",
              question: "Where should resized product images be cached?",
              options: [{ label: "CDN edge cache" }, { label: "Redis" }, { label: "Local disk" }],
            },
          ],
        };
      case "t3_thread_read": {
        const transcript = transcripts[threadId];
        return {
          thread: { threadId, title: "", status: "", itemCount: 1, updatedAt: ago(0) },
          items: transcript
            ? [
                { type: "user_message", text: transcript.prompt },
                { type: "assistant_message", text: transcript.reply },
              ]
            : [],
        };
      }
      default:
        return {};
    }
  },
} as unknown as T3Client;

const KEY = "demo";
const inbox = new Inbox(t3, 60_000);
await inbox.poll();
const { server } = createBridgeServer({ t3, inbox, key: KEY, staticDir: join(root, "dist") });
await new Promise<void>((done) => server.listen(0, "127.0.0.1", done));
const appUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}/?k=${KEY}`;

// The npm wrapper runs the native binary synchronously, so spawn the binary itself to own its PID.
const projectRequire = createRequire(join(root, "package.json"));
const simulatorRequire = createRequire(projectRequire.resolve("@evenrealities/evenhub-simulator/package.json"));
const binary = simulatorRequire.resolve(`@evenrealities/sim-${process.platform}-${process.arch}/bin/evenhub-simulator`);
const port = await freePort();
const simulator = spawn(binary, [appUrl, "--automation-port", String(port), "--no-glow"], { stdio: "ignore" });
const automation = `http://127.0.0.1:${port}`;

try {
  await waitFor(() => fetch(`${automation}/api/ping`).then((response) => response.ok));
  await mkdir(join(root, "../../docs"), { recursive: true });
  // No render-complete signal is exposed, so give each screen a moment to draw.
  const settle = () => delay(1500);
  const press = async (action: string) => {
    await fetch(`${automation}/api/input`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ action }),
    });
    await settle();
  };
  const shoot = async (name: string) => {
    const response = await fetch(`${automation}/api/screenshot/glasses`);
    const file = join(root, "../../docs", `${name}.png`);
    await writeFile(file, Buffer.from(await response.arrayBuffer()));
    // The framebuffer is transparent, which is unreadable on a light page; put it on a black lens.
    execFileSync("magick", [
      file,
      "-background",
      "black",
      "-alpha",
      "remove",
      "-filter",
      "point",
      "-resize",
      "200%",
      "-bordercolor",
      "black",
      "-border",
      "32",
      file,
    ]);
    console.log(`docs/${name}.png`);
  };

  await delay(4000);
  await shoot("inbox");
  await press("click");
  await shoot("thread");
  await press("click");
  await shoot("question");
  await press("double_click");
  await press("double_click");
  for (let step = 0; step < 3; step++) await press("down");
  await press("click");
  await shoot("reply");
} finally {
  simulator.kill();
  server.close();
}

function freePort(): Promise<number> {
  return new Promise((done, fail) => {
    const probe = createServer().listen(0, "127.0.0.1", () => {
      const { port } = probe.address() as AddressInfo;
      probe.close(() => done(port));
    });
    probe.on("error", fail);
  });
}

async function waitFor(check: () => Promise<boolean>): Promise<void> {
  for (let attempt = 0; attempt < 60; attempt++) {
    if (await check().catch(() => false)) return;
    await delay(500);
  }
  throw new Error("The simulator did not start.");
}
