import { createHmac, timingSafeEqual } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { createServer as createHttpsServer, type ServerOptions } from "node:https";
import { extname, join, normalize, sep } from "node:path";
import type { Answers } from "@t3-even/shared/model";
import type { Device } from "./device.ts";
import type { Inbox } from "./inbox.ts";
import type { Notifications } from "./notifications.ts";
import { ToolError, type T3Client } from "./t3.ts";
import { answerQuestion, readThreadView } from "./threads.ts";
import { Sessions } from "./sessions.ts";
import { MAX_AUDIO, type Voice } from "./voice.ts";
import { widgetData } from "./widget.ts";

type Middleware = (request: IncomingMessage, response: ServerResponse, next: () => void) => void;

export interface HttpOptions {
  readonly t3: T3Client;
  readonly inbox: Inbox;
  readonly key: string;
  readonly notifications?: Notifications;
  readonly notifyUser?: string;
  readonly traceNative?: boolean;
  readonly device?: Device;
  /** Must be restricted to trusted clients by the mutually authenticated proxy. */
  readonly allowPreview?: boolean;
  readonly voice?: Voice;
  readonly allowHistory?: boolean;
  readonly tls?: ServerOptions;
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
  const sessions = options.device && options.allowHistory ? new Sessions(options.inbox) : undefined;
  let assets: Middleware = (request, response) =>
    void serveStatic(options.staticDir, request, response).catch(() => {
      if (!response.headersSent) response.writeHead(400);
      response.end();
    });
  const listener = (request: IncomingMessage, response: ServerResponse) => {
    // A leading "//" would parse as a host, and some clients send one.
    request.url = (request.url ?? "/").replace(/^\/{2,}/, "/");
    const url = URL.parse(request.url, "http://bridge");
    if (!url) {
      response.writeHead(400).end();
      return;
    }
    if (!url.pathname.startsWith("/api/")) {
      if (options.device) {
        const preview =
          /^\/preview\/(?:index\.html|assets\/[A-Za-z0-9_-]+\.(?:js|css)|widget\/(?:manifest|layout)\.json)?$/;
        if (!options.allowPreview || !preview.test(url.pathname) || !["GET", "HEAD"].includes(request.method ?? "")) {
          return sendJson(response, 404, { error: "Not found." });
        }
        request.url = url.pathname.slice("/preview".length);
      }
      assets(request, response, () => response.writeHead(404).end());
      return;
    }
    handleApi(options, request, response, url, sessions).catch(() => {
      console.error("Bridge request failed.");
      if (!response.headersSent) sendJson(response, 502, { error: "T3 request failed." });
      else response.end();
    });
  };
  const server = options.tls ? createHttpsServer(options.tls, listener) : createServer(listener);
  return { server, use: (middleware) => (assets = middleware) };
}

async function handleApi(
  options: HttpOptions,
  request: IncomingMessage,
  response: ServerResponse,
  url: URL,
  sessions?: Sessions,
) {
  const { inbox, t3 } = options;
  if (url.pathname === "/api/widget" || url.pathname === "/api/notifications") {
    if (options.traceNative) {
      response.on("finish", () => console.log(`Even ${url.pathname} HTTP ${response.statusCode}`));
    }
    return handleNative(options, request, response, url);
  }
  // The installed WebView has its own origin. Allow explicit bearer requests only,
  // without cookies or cross-origin access to the QR stream.
  if (request.method === "OPTIONS" || request.headers.authorization) {
    response.setHeader("Access-Control-Allow-Origin", "*");
    response.setHeader("Access-Control-Allow-Methods", "GET, POST, OPTIONS");
    response.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type");
    if (request.method === "OPTIONS") {
      response.writeHead(204).end();
      return;
    }
  }
  const bearer = request.headers.authorization?.startsWith("Bearer ")
    ? request.headers.authorization.slice(7)
    : undefined;
  if (options.device && request.method === "POST" && url.pathname === "/api/pair") {
    const issued = options.device.pair(bearer);
    if (issued) options.notifications?.clearLaunch();
    return issued ? sendJson(response, 200, issued) : sendJson(response, 401, { error: "Invalid or expired code." });
  }
  const authenticated = options.device ? options.device.interactive(bearer) : authorized(request, url, options.key);
  if (!authenticated || (url.pathname === "/api/pair" && !bearer)) {
    sendJson(response, 401, { error: "Missing or wrong glasses key." });
    return;
  }
  if (request.method === "POST" && url.pathname === "/api/pair") {
    sendJson(response, 200, { binding: widgetBinding(options) });
    return;
  }
  if (!options.device && request.method === "GET" && url.pathname === "/api/events") {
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
    const launch = options.device ? options.notifications?.launch(inbox) : undefined;
    sendJson(response, 200, {
      ...inbox.snapshot,
      ...(options.device && options.voice ? { canVoice: true } : {}),
      ...(sessions ? { canBrowse: true } : {}),
      launch,
    });
    return;
  }
  if (sessions && request.method === "GET") {
    if (url.pathname === "/api/sessions") {
      const raw = url.searchParams.get("cursor") ?? "0";
      if (!/^\d{1,9}$/.test(raw)) return sendJson(response, 400, { error: "Invalid cursor." });
      return sendJson(response, 200, await sessions.list(t3, Number(raw)));
    }
    const id = /^\/api\/sessions\/([A-Za-z0-9:_-]{1,200})$/.exec(url.pathname)?.[1];
    if (id) {
      const view = await sessions.read(t3, id);
      return view ? sendJson(response, 200, view) : sendJson(response, 404, { error: "Refresh session list." });
    }
  }
  const voiceRoute =
    /^\/api\/(threads|sessions)\/([A-Za-z0-9:_-]{1,200})\/voice\/(queue|transcribe|send|steer|replace|cancel)$/.exec(
      url.pathname,
    );
  if (
    options.device &&
    options.voice &&
    bearer &&
    voiceRoute &&
    request.method === (voiceRoute[3] === "queue" ? "GET" : "POST")
  ) {
    const route = voiceRoute[1]!,
      handle = voiceRoute[2]!,
      action = voiceRoute[3]!;
    const target =
      route === "sessions"
        ? (await sessions?.visible(handle))?.target
        : inbox.entry(handle)
          ? inbox.target(handle)
          : null;
    if (!target) return sendJson(response, 404, { error: "Refresh the thread." });
    const scope = createHmac("sha256", bearer)
      .update(JSON.stringify([target.environmentId, target.threadId]))
      .digest("hex");
    if (action === "queue") {
      const cursor = url.searchParams.get("cursor") ?? "0";
      if (!/^\d{1,6}$/.test(cursor)) return sendJson(response, 400, { error: "Invalid queue cursor." });
      return sendJson(response, 200, await options.voice.queue(t3, target, scope, Number(cursor)));
    }
    if (action === "transcribe") {
      if (request.headers["content-type"] !== "application/octet-stream")
        return sendJson(response, 415, { error: "Expected PCM." });
      const chunks: Buffer[] = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > MAX_AUDIO) return sendJson(response, 413, { error: "Recording too long." });
        chunks.push(chunk);
      }
      if (size < 6400 || size % 2) return sendJson(response, 400, { error: "Invalid audio." });
      const draft = await options.voice.preview(scope, Buffer.concat(chunks));
      return draft ? sendJson(response, 200, draft) : sendJson(response, 409, { error: "No draft." });
    }
    const body = await readBody(request);
    if (typeof body?.id !== "string") return sendJson(response, 400, { error: "Expected draft ID." });
    const result = await options.voice.act(
      t3,
      target,
      scope,
      body.id,
      action,
      typeof body.draftId === "string" ? body.draftId : undefined,
    );
    return result
      ? sendJson(response, 200, result)
      : sendJson(response, 409, { error: "Draft or queue item unavailable." });
  }
  const match = THREAD_ROUTE.exec(url.pathname);
  if (options.device && match?.[1] && !inbox.entry(match[1])) {
    return sendJson(response, 404, { error: "Not in the current inbox." });
  }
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
    if (!inbox.requestIds(match[1]).includes(body.requestId)) {
      sendJson(response, 409, { error: "No matching pending question." });
      return;
    }
    try {
      await answerQuestion(t3, inbox, match[1], body.requestId, body.answers as Answers);
    } catch (error) {
      if (error instanceof ToolError && /"code"\s*:\s*"runtime_mode_escalation_denied"/.test(error.message)) {
        return sendJson(response, 403, { error: "T3 access level too low for this thread." });
      }
      throw error;
    }
    sendJson(response, 200, { ok: true });
    return;
  }
  sendJson(response, 404, { error: "Not found." });
}

function widgetBinding({ key, t3 }: HttpOptions): string {
  return createHmac("sha256", key)
    .update("widget:" + t3.origin)
    .digest("base64url");
}

async function handleNative(options: HttpOptions, request: IncomingMessage, response: ServerResponse, url: URL) {
  if (request.method !== "POST") return sendJson(response, 405, { error: "POST required." });
  if (request.headers["content-type"]?.split(";")[0]?.trim().toLowerCase() !== "application/json") {
    return sendJson(response, 415, { error: "Expected JSON." });
  }
  const { inbox, notifications, notifyUser } = options;
  const recipient = request.headers["x-evenhub-recipient-id"];
  if (
    recipient !== undefined &&
    (typeof recipient !== "string" || !/^[!-~]{1,256}$/.test(recipient) || recipient.includes(","))
  ) {
    return sendJson(response, 400, { error: "Invalid recipient." });
  }
  const body = await readBody(request);
  if (url.pathname === "/api/widget") {
    const scope = options.device?.widget(body?.binding);
    if (options.device ? !scope : typeof body?.binding !== "string" || !matches(body.binding, widgetBinding(options))) {
      return sendJson(response, 401, { error: "Pair the widget in plugin settings." });
    }
    if (recipient) notifications?.bind(scope ? scope + ":" + recipient : recipient);
    return sendJson(response, 200, widgetData(inbox));
  }
  // The host sends the configured URL verbatim. Private packages use a
  // notification-only address. Local Serve uses verified proxy identity instead.
  const scope = options.device?.notifications(url.searchParams.get("channel"));
  const local = ["127.0.0.1", "::1", "::ffff:127.0.0.1"].includes(request.socket.remoteAddress ?? "");
  const trusted = options.device
    ? !!scope
    : local && notifyUser && request.headers["tailscale-user-login"] === notifyUser;
  if (!trusted || !notifications) {
    return sendJson(response, 403, { error: "Notification access denied." });
  }
  const ids = body?.receivedIds;
  if (
    !recipient ||
    !body ||
    Object.keys(body).length !== 1 ||
    !Array.isArray(ids) ||
    ids.length > 64 ||
    ids.some((id) => typeof id !== "string" || !id.trim() || id.length > 256)
  ) {
    return sendJson(response, 400, { error: "Invalid notification request." });
  }
  const notification = notifications.poll(
    scope ? scope + ":" + recipient : recipient,
    ids,
    inbox.syncedAt !== null && !inbox.snapshot.error,
  );
  if (options.traceNative) console.log(`Even ACKs ${ids.length}, event available ${notification.available}`);
  return sendJson(response, 200, { notification });
}

function authorized(request: IncomingMessage, url: URL, key: string): boolean {
  const header = request.headers.authorization;
  // EventSource cannot set headers, so the stream takes the key as a query parameter.
  const presented =
    header === undefined ? (url.searchParams.get("k") ?? "") : header.startsWith("Bearer ") ? header.slice(7) : "";
  return matches(presented, key);
}

function matches(presented: string, key: string): boolean {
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
    "cache-control": relative.startsWith("/assets/") ? "public, max-age=31536000, immutable" : "no-cache",
    "referrer-policy": "no-referrer",
  });
  createReadStream(file).pipe(response);
}
