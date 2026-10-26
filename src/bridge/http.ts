import { timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { extname, join, normalize, sep } from "node:path";
import type { Answers } from "../shared/model.ts";
import type { Inbox } from "./inbox.ts";
import type { T3Client } from "./t3.ts";
import { answerQuestion, readThreadView } from "./threads.ts";

type Middleware = (request: IncomingMessage, response: ServerResponse, next: () => void) => void;

export interface HttpOptions {
  readonly t3: T3Client;
  readonly inbox: Inbox;
  readonly key: string;
  /** Built glasses app, served when no dev middleware is given. */
  readonly staticDir: string;
}

const THREAD_ROUTE = /^\/api\/threads\/([A-Za-z0-9:_-]{1,200})(\/answer)?$/;
const MAX_BODY_BYTES = 16 * 1024;
const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".json": "application/json",
};

export function createBridgeServer(options: HttpOptions): { server: Server; use: (middleware: Middleware) => void } {
  let assets: Middleware = (request, response) =>
    void serveStatic(options.staticDir, request, response).catch(() => {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    });
  const server = createServer((request, response) => {
    // A leading "//" would parse as a host, and some clients send one.
    request.url = (request.url ?? "/").replace(/^\/{2,}/, "/");
    const url = URL.parse(request.url, "http://bridge");
    if (!url) {
      response.writeHead(400).end();
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      assets(request, response, () => response.writeHead(404).end());
      return;
    }
    if (!authorized(request, url, options.key)) {
      sendJson(response, 401, { error: "Missing or wrong glasses key." });
      return;
    }
    handleApi(options, request, response, url).catch((error: unknown) => {
      console.error(`${request.method} ${url.pathname} failed:`, error instanceof Error ? error.message : error);
      if (!response.headersSent) sendJson(response, 502, { error: "T3 request failed." });
      else response.end();
    });
  });
  return { server, use: (middleware) => (assets = middleware) };
}

async function handleApi(options: HttpOptions, request: IncomingMessage, response: ServerResponse, url: URL) {
  const { inbox, t3 } = options;
  if (request.method === "GET" && url.pathname === "/api/events") {
    response.writeHead(200, {
      "content-type": "text/event-stream",
      "cache-control": "no-store",
      connection: "keep-alive",
    });
    const send = (snapshot: unknown) => response.write(`event: inbox\ndata: ${JSON.stringify(snapshot)}\n\n`);
    send(inbox.snapshot);
    const unsubscribe = inbox.subscribe(send);
    // Keeps phone and proxy idle timers from closing a quiet stream.
    const heartbeat = setInterval(() => response.write(": ping\n\n"), 25_000);
    request.on("close", () => {
      clearInterval(heartbeat);
      unsubscribe();
    });
    return;
  }
  if (request.method === "GET" && url.pathname === "/api/inbox") {
    sendJson(response, 200, inbox.snapshot);
    return;
  }
  const match = THREAD_ROUTE.exec(url.pathname);
  if (match?.[1] && !match[2] && request.method === "GET") {
    sendJson(response, 200, await readThreadView(t3, inbox, match[1]));
    return;
  }
  if (match?.[1] && match[2] && request.method === "POST") {
    const body = await readBody(request);
    if (typeof body?.requestId !== "string" || typeof body.answers !== "object" || body.answers === null) {
      sendJson(response, 400, { error: "Expected { requestId, answers }." });
      return;
    }
    await answerQuestion(t3, inbox, match[1], body.requestId, body.answers as Answers);
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 404, { error: "Not found." });
}

function authorized(request: IncomingMessage, url: URL, key: string): boolean {
  const header = request.headers.authorization;
  // EventSource cannot set headers, so the stream takes the key as a query parameter.
  const presented = header?.startsWith("Bearer ") ? header.slice(7) : (url.searchParams.get("k") ?? "");
  const left = Buffer.from(presented);
  const right = Buffer.from(key);
  return left.length === right.length && timingSafeEqual(left, right);
}

async function readBody(request: IncomingMessage): Promise<Record<string, unknown> | undefined> {
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const chunk of request) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY_BYTES) return undefined;
    chunks.push(chunk as Buffer);
  }
  try {
    const value: unknown = JSON.parse(Buffer.concat(chunks).toString("utf8"));
    return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

function sendJson(response: ServerResponse, status: number, value: unknown): void {
  response
    .writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
    .end(JSON.stringify(value));
}

async function serveStatic(root: string, request: IncomingMessage, response: ServerResponse): Promise<void> {
  const pathname = decodeURIComponent(new URL(request.url ?? "/", "http://bridge").pathname);
  const normalized = normalize(pathname).replace(/^(\.\.[/\\])+/, "");
  const relative = normalized.endsWith("/") ? `${normalized}index.html` : normalized;
  const file = join(root, relative);
  const info = await stat(file).catch(() => undefined);
  if (!file.startsWith(join(root, sep)) || !info?.isFile()) {
    response.writeHead(404).end();
    return;
  }
  response.writeHead(200, {
    "content-type": TYPES[extname(file)] ?? "application/octet-stream",
    "cache-control": relative === "/index.html" ? "no-cache" : "public, max-age=31536000, immutable",
  });
  createReadStream(file).pipe(response);
}
