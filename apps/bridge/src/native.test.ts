import { readFileSync } from "node:fs";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Device } from "./device.ts";
import { createBridgeServer } from "./http.ts";
import { Inbox, type ListedThread } from "./inbox.ts";
import { Notifications, type NotificationState } from "./notifications.ts";
import type { T3Client } from "./t3.ts";
import { widgetData } from "./widget.ts";

afterEach(() => vi.restoreAllMocks());

function thread(threadId: string, status = "waiting", age = 0): ListedThread {
  return {
    threadId,
    title: "Private " + threadId,
    itemCount: 1,
    status,
    updatedAt: new Date(Date.now() - age).toISOString(),
  };
}

function fixture() {
  let saved: NotificationState | undefined;
  let down = false;
  const threads: ListedThread[] = [];
  const questions = new Map<string, string[]>();
  const t3 = {
    features: async () => ({ links: false, allProjects: false, pendingRequest: false }),
    origin: "http://localhost",
    call: async (name: string, args: { threadId: string; cursor: number }) => {
      if (down) throw new Error("offline");
      if (name === "t3_project_list") return { projects: [{ id: "p", title: "Project" }], nextCursor: null };
      if (name === "t3_thread_list") {
        const end = args.cursor + 50;
        return { threads: threads.slice(args.cursor, end), nextCursor: end < threads.length ? end : null };
      }
      if (name === "t3_pending_request_list") return { requestIds: questions.get(args.threadId) ?? [] };
      throw new Error("Unexpected call: " + name);
    },
  } as unknown as T3Client;
  const restart = () => {
    const notifications = new Notifications(saved, (state) => {
      saved = structuredClone(state);
    });
    const inbox = new Inbox(t3, 5000, (source) => notifications.sync(source));
    return { notifications, inbox, t3 };
  };
  return {
    ...restart(),
    restart,
    threads,
    questions,
    saved: () => saved,
    offline: () => {
      down = true;
    },
  };
}

async function start(device?: Device, allowPreview = false) {
  const mock = fixture();
  const { server } = createBridgeServer({
    ...mock,
    device,
    allowPreview,
    key: "qr-key",
    staticDir: "../even/public",
    notifyUser: "test@example.test",
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
  const post = (path: string, body: unknown, recipient = "phone", user = "test@example.test") =>
    fetch(base + path, {
      method: "POST",
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        ...(recipient && { "X-EvenHub-Recipient-Id": recipient }),
        ...(user && { "Tailscale-User-Login": user }),
      },
      body: JSON.stringify(body),
    });
  const response = await fetch(base + "/pair", {
    method: "POST",
    headers: { authorization: "Bearer " + (device?.enroll() ?? "qr-key") },
  });
  expect(response.headers.get("access-control-allow-origin")).toBe("*");
  const { binding, interactive } = (await response.json()) as { binding: string; interactive: string };
  return {
    ...mock,
    base,
    post,
    binding,
    interactive,
    [Symbol.asyncDispose]: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("native requests", () => {
  it("isolates credentials, requires both a valid binding and authenticated notification transport", async () => {
    await using bridge = await start();
    const { inbox, threads, post, base, binding } = bridge;
    expect(binding).toBeTruthy();
    expect(binding).not.toBe("qr-key");
    expect((await post("/pair", {})).status).toBe(401);
    expect((await post("/pair?k=qr-key", {})).status).toBe(401);
    expect((await fetch(base + "/widget?k=qr-key")).status).toBe(405);
    const preflight = await fetch(base + "/pair", { method: "OPTIONS" });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-headers")).toContain("Authorization");
    expect((await fetch(base + "/inbox?k=" + binding)).status).toBe(401);
    expect((await post("/widget", { binding: "qr-key" })).status).toBe(401);
    expect((await post("/widget", { binding }, "")).status).toBe(200);
    expect(bridge.saved()).toBeUndefined();
    await inbox.poll();
    await post("/widget", { binding });
    threads.push(thread("x"));
    await inbox.poll();
    const poll = { receivedIds: [] };
    expect((await post("/notifications", poll, "phone", "")).status).toBe(403);
    expect((await post("/notifications", poll, "phone", "other")).status).toBe(403);
    expect((await post("/notifications", poll, "")).status).toBe(400);
    expect((await post("/widget", { binding: "bad" }, "other")).status).toBe(401);
    expect(await (await post("/notifications", poll, "other")).json()).toEqual({ notification: { available: false } });
    const response = await post("/notifications", poll);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const { notification } = (await response.json()) as { notification: { id: string; description: string } };
    expect(notification.description).toMatch(/approval/);
    expect(JSON.stringify(notification)).not.toMatch(/Private|Project|phone/);
    expect(JSON.stringify(bridge.saved())).not.toMatch(/Private|Project|phone/);
    await post("/widget", { binding });
    await post("/notifications", { receivedIds: [notification.id] }, "other");
    expect(await (await post("/notifications", poll)).json()).toEqual({ notification });
    await post("/widget", { binding }, "replacement");
    for (const recipient of ["phone", "replacement"]) {
      expect(await (await post("/notifications", poll, recipient)).json()).toEqual({
        notification: { available: false },
      });
    }
  });

  it("validates the fixed notification envelope and accepts repeated acknowledgments before choosing the head", async () => {
    await using bridge = await start();
    const { inbox, threads, post, binding, questions } = bridge;
    await post("/widget", { binding });
    await inbox.poll();
    questions.set("q", ["request"]);
    threads.push(thread("q"), thread("f", "failed"), thread("d", "completed"));
    await inbox.poll();
    const poll = async (...receivedIds: string[]) => {
      const result = (await (await post("/notifications", { receivedIds })).json()) as {
        notification: { id: string; description: string };
      };
      return result.notification;
    };
    const first = await poll();
    expect(first.description).toMatch(/question/);
    for (const receivedIds of [null, 1, [1], [""], ["a".repeat(257)], Array(65).fill(first.id)]) {
      expect((await post("/notifications", { receivedIds })).status).toBe(400);
    }
    expect((await post("/notifications", { receivedIds: [first.id], binding })).status).toBe(400);
    expect(await poll()).toEqual(first);
    const second = await poll(first.id, first.id);
    expect(second.description).toMatch(/failed/);
    expect(await poll(first.id)).toEqual(second);
    await inbox.poll();
    expect(await poll(first.id, second.id)).toEqual({ available: false });
    expect(await poll(second.id)).toEqual({ available: false });
  });

  it("counts every page, preserves the interactive limit and refreshes the last good sync time", async () => {
    await using bridge = await start();
    const { inbox, threads, post, binding, questions } = bridge;
    const clock = vi.spyOn(Date, "now").mockReturnValue(Date.parse("2026-01-10T12:05:00Z"));
    questions.set("ask", ["r"]);
    threads.push(...Array.from({ length: 51 }, (_, i) => thread(String(i), "completed")));
    threads.push(thread("49", "completed")); // Page overlap must not inflate counts.
    threads.push(thread("ask"), thread("check"), thread("err", "failed"), thread("work", "running"));
    await inbox.poll();
    expect(inbox.snapshot.entries).toHaveLength(20);
    const card = await (await post("/widget", { binding })).json();
    expect(card).toEqual({
      sync: "T3 Code",
      questions: "1 question",
      approvals: "1 approval",
      failed: "1 failed",
      running: "1 running",
      done: "51 completed",
      first: "Ask   Project / Private ask",
      second: "Review   Project / Private check",
      third: "Failed   Project / Private err",
      fourth: "Running   Project / Private work",
    });
    clock.mockReturnValue(Date.parse("2026-01-10T12:08:00Z"));
    await inbox.poll();
    expect(inbox.syncedAt).toBe(Date.now());
    expect(widgetData(inbox).sync).toBe("T3 Code");
    vi.spyOn(console, "error").mockImplementation(() => {});
    bridge.offline();
    await inbox.poll();
    expect(widgetData(inbox)).toEqual({ ...(card as object), sync: "T3 offline" });
  });
});

describe("notification lifecycle", () => {
  it("seeds silently, notices replacement questions, reconciles after restart and never replays acknowledgments", async () => {
    const { notifications, inbox, threads, questions, restart } = fixture();
    notifications.bind("p");
    threads.push(thread("ask"), thread("old", "failed"));
    questions.set("ask", ["initial"]);
    await inbox.poll();
    expect(notifications.poll("p", [], true)).toEqual({ available: false });
    questions.set("ask", ["new"]);
    threads[0] = thread("ask", "waiting", 500);
    await inbox.poll();
    const first = notifications.poll("p", [], true);
    expect(first.available).toBe(true);
    threads[0] = thread("ask", "waiting", 200);
    await inbox.poll();
    const next = restart();
    expect(next.notifications.poll("p", [], true)).toEqual({ available: false });
    await next.inbox.poll();
    expect(next.notifications.poll("p", [], false)).toEqual({ available: false });
    expect(next.notifications.poll("p", [], true)).toEqual(first);
    expect(next.notifications.poll("p", [first.id!], true)).toEqual({ available: false });
    const last = restart();
    await last.inbox.poll();
    expect(last.notifications.poll("p", [], true)).toEqual({ available: false });
  });

  it("drops resolved, expired and old events and bounds the queue", async () => {
    const { notifications, inbox, threads, saved } = fixture();
    const clock = vi.spyOn(Date, "now").mockReturnValue(2_000_000);
    notifications.bind("p");
    await inbox.poll();
    threads.push(thread("old", "failed", 1_000_000), thread("done", "completed"), thread("cancel", "cancelled"), {
      ...thread("delegated"),
      pendingRequestCount: 0,
    });
    await inbox.poll();
    expect(saved()?.pending).toHaveLength(0);
    threads.push(thread("ask"));
    await inbox.poll();
    expect(saved()?.pending).toHaveLength(1);
    threads.pop();
    await inbox.poll();
    expect(saved()?.pending).toHaveLength(0);
    threads.push(...Array.from({ length: 80 }, (_, i) => thread(String(i), "failed")));
    await inbox.poll();
    expect(saved()?.pending).toHaveLength(64);
    clock.mockReturnValue(3_000_000);
    expect(notifications.poll("p", [], true)).toEqual({ available: false });
    await inbox.poll();
    expect(saved()?.pending).toHaveLength(0);
  });
});

it("keeps the native manifest, sample, view bounds and live fields consistent", () => {
  const load = (name: string) => JSON.parse(readFileSync("../even/public/widget/" + name + ".json", "utf8"));
  const manifest = load("manifest");
  const layout = load("layout");
  expect(manifest.notify.interval).toBe(60);
  expect(manifest.data.interval).toBe(60);
  expect(manifest.data.endpoint).not.toBe(manifest.notify.endpoint);
  expect(manifest.data.request).toMatchObject({ method: "POST", body: { binding: { from: "config.binding" } } });
  expect(manifest.config.binding.required).toBe(true);
  const fields = widgetData(fixture().inbox);
  for (const [view, width] of [
    ["card", 352],
    ["expanded", 576],
  ] as const) {
    const { textObject, containerTotalNum } = layout[view];
    expect(textObject).toHaveLength(containerTotalNum);
    expect(containerTotalNum).toBeLessThanOrEqual(8);
    for (const box of textObject) {
      expect(box.xPosition + box.width).toBeLessThanOrEqual(width);
      expect(box.yPosition + box.height).toBeLessThanOrEqual(288);
      const name = box.containerName;
      expect(manifest.bindings[name].from).toBe("data." + name);
      expect(manifest.data.responseMap[name]).toBe("$." + name);
      expect(Buffer.byteLength(manifest.defaultData.response[name])).toBeLessThanOrEqual(32);
      expect(fields).toHaveProperty(name);
    }
  }
});

function localDevice() {
  let state: ReturnType<NonNullable<ConstructorParameters<typeof Device>[0]>>;
  return new Device(
    () => state,
    (next) => {
      state = next;
    },
  );
}

it("expires pairing codes, consumes once, replaces old access and revokes channels", () => {
  const device = localDevice();
  const clock = vi.spyOn(Date, "now").mockReturnValue(100);
  const old = device.enroll();
  clock.mockReturnValue(600_100);
  expect(device.pair(old)).toBeUndefined();
  const code = device.enroll();
  expect(code).toMatch(/^[A-F0-9]{20}$/);
  const first = device.pair(code.toLowerCase())!;
  expect(device.pair(code)).toBeUndefined();
  expect(device.interactive(first.interactive)).toBe(true);
  expect(device.widget(first.binding)).toBeTruthy();
  const channel = device.channel();
  expect(device.notifications(channel)).toBe(device.widget(first.binding));
  const second = device.pair(device.enroll())!;
  expect(device.interactive(first.interactive)).toBe(false);
  expect(device.widget(first.binding)).toBeUndefined();
  expect(device.notifications(channel)).toBe(device.widget(second.binding));
  device.revoke();
  expect(device.channel()).not.toBe(channel);
  expect(device.interactive(second.interactive)).toBe(false);
  expect(device.widget(second.binding)).toBeUndefined();
  expect(device.notifications(channel)).toBeUndefined();
});

it("isolates public device requests from QR keys, forwarded identity, other apps and prior enrollments", async () => {
  const device = localDevice();
  await using bridge = await start(device);
  const { base, post, binding, interactive, threads, inbox } = bridge;
  const get = (path: string, value: string) => fetch(base + path, { headers: { authorization: "Bearer " + value } });
  expect((await get("/inbox", interactive)).status).toBe(200);
  expect((await get("/inbox", binding)).status).toBe(401);
  expect((await get("/inbox", "qr-key")).status).toBe(401);
  expect((await fetch(base + "/inbox?k=" + interactive)).status).toBe(401);
  expect((await get("/threads/unknown", interactive)).status).toBe(404);
  expect((await get("/events", interactive)).status).toBe(404);
  expect((await get("/../widget/manifest.json", interactive)).status).toBe(404);
  await inbox.poll();
  expect((await post("/widget", { binding: interactive })).status).toBe(401);
  expect((await post("/widget", { binding })).status).toBe(200);
  threads.push(thread("notice", "failed"));
  await inbox.poll();
  const path = "/notifications?channel=" + device.channel();
  const poll = { receivedIds: [] };
  expect((await post("/notifications", poll)).status).toBe(403);
  expect((await post("/notifications?channel=" + binding, poll)).status).toBe(403);
  expect(await (await post(path, poll, "phone", "")).json()).toMatchObject({ notification: { available: true } });
  device.pair(device.enroll());
  expect(await (await post(path, poll)).json()).toEqual({ notification: { available: false } });
  expect((await get("/inbox", interactive)).status).toBe(401);
  device.revoke();
  expect((await post(path, poll)).status).toBe(403);
});

it("only exposes allowlisted unpersonalized files on the optional preview route", async () => {
  await using off = await start(localDevice());
  expect((await fetch(off.base + "/../preview/widget/manifest.json")).status).toBe(404);
  await using on = await start(localDevice(), true);
  const url = on.base + "/../preview/";
  const response = await fetch(url + "widget/manifest.json");
  expect(response.status).toBe(200);
  expect(await response.text()).not.toContain("channel=");
  expect((await fetch(url + "widget/private.json")).status).toBe(404);
  expect((await fetch(url + "widget/manifest.json", { method: "POST" })).status).toBe(404);
});
