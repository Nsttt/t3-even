import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { describe, expect, it } from "vitest";
import type { InboxSnapshot, ThreadView } from "@t3-even/shared/model";
import { createBridgeServer } from "./http.ts";
import { Inbox } from "./inbox.ts";
import type { T3Client } from "./t3.ts";

const threads = [
  { threadId: "done", title: "Done thing", status: "completed", updatedAt: "2026-10-26T10:00:00Z", itemCount: 500 },
  { threadId: "ask", title: "Asks you", status: "waiting", updatedAt: "2026-10-26T09:00:00Z", itemCount: 3 },
  { threadId: "new", title: "Never run", status: "idle", updatedAt: "2026-10-26T11:00:00Z", itemCount: 0 },
];

function fakeT3() {
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const replies: Record<string, (args: Record<string, unknown>) => unknown> = {
    t3_project_list: () => ({ projects: [{ id: "p1", title: "t3code" }], nextCursor: null }),
    t3_thread_list: () => ({ threads }),
    t3_pending_request_list: (args) => ({ requestIds: args.threadId === "ask" ? ["r1"] : [] }),
    t3_pending_request_read: () => ({
      requestId: "r1",
      questions: [{ id: "q", header: "Pick", question: "Which?", options: [{ label: "A" }] }],
    }),
    t3_thread_read: (args) => ({
      thread: { threadId: args.threadId, title: "x", status: "completed", itemCount: 500, updatedAt: "" },
      // The reply sits outside the first look-back window, so the bridge must widen it.
      items:
        (args.afterPosition as number) > 100
          ? [{ type: "user_message", text: "tool noise only" }]
          : [
              { type: "user_message", text: "Please fix" },
              { type: "assistant_message", text: "Fixed it.", textTruncated: true },
            ],
    }),
    t3_pending_request_respond: () => ({}),
  };
  const client = {
    features: async () => ({ links: false, allProjects: false, pendingRequest: false }),
    call: async (name: string, args: Record<string, unknown> = {}) => {
      calls.push({ name, args });
      return replies[name]!(args);
    },
  };
  return { t3: client as unknown as T3Client, calls };
}

async function start() {
  const { t3, calls } = fakeT3();
  const inbox = new Inbox(t3, 60_000);
  await inbox.poll();
  const { server } = createBridgeServer({ t3, inbox, key: "secret", staticDir: "/nonexistent" });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const get = (path: string, key = "secret") =>
    fetch(`${base}${path}`, { headers: { authorization: `Bearer ${key}` } });
  return {
    base,
    get,
    calls,
    [Symbol.asyncDispose]: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

describe("bridge HTTP API", () => {
  it("refuses API calls without the glasses key", async () => {
    await using bridge = await start();
    expect((await fetch(`${bridge.base}/api/inbox`)).status).toBe(401);
    expect((await bridge.get("/api/inbox", "wrong")).status).toBe(401);
    expect((await fetch(`${bridge.base}/api/inbox?k=secret`)).status).toBe(200);
  });

  it("lists what needs attention first and leaves idle threads out", async () => {
    await using bridge = await start();
    const snapshot = (await (await bridge.get("/api/inbox")).json()) as InboxSnapshot;
    expect(snapshot.entries.map((entry) => [entry.threadId, entry.attention])).toEqual([
      ["ask", "question"],
      ["done", "done"],
    ]);
  });

  it("finds the latest reply beyond the first window and attaches the pending question", async () => {
    await using bridge = await start();
    const view = (await (await bridge.get("/api/threads/done")).json()) as ThreadView;
    expect(view.reply).toBe("Fixed it....");
    expect(view.prompt).toBe("Please fix");
    expect(view.question).toBeNull();
    const asked = (await (await bridge.get("/api/threads/ask")).json()) as ThreadView;
    expect(asked.question?.questions[0]?.options).toEqual([{ label: "A", value: "A" }]);
  });

  it("forwards an answer to T3", async () => {
    await using bridge = await start();
    const response = await fetch(`${bridge.base}/api/threads/ask/answer`, {
      method: "POST",
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: JSON.stringify({ requestId: "r1", answers: { q: "A" } }),
    });
    expect(response.status).toBe(200);
    expect(bridge.calls.find((call) => call.name === "t3_pending_request_respond")?.args).toEqual({
      threadId: "ask",
      requestId: "r1",
      answers: { q: "A" },
    });
  });

  it("only forwards answers for a listed pending question on that thread", async () => {
    await using bridge = await start();
    const response = await fetch(`${bridge.base}/api/threads/ask/answer`, {
      method: "POST",
      headers: { authorization: "Bearer secret", "content-type": "application/json" },
      body: JSON.stringify({ requestId: "tool-approval", answers: { q: "yes" } }),
    });
    expect(response.status).toBe(409);
    expect(bridge.calls.some((call) => call.name === "t3_pending_request_respond")).toBe(false);
  });

  it("survives odd request paths instead of crashing", async () => {
    await using bridge = await start();
    // The Even Hub simulator sent this when the shell escaped "=" in a pasted URL.
    expect(await rawStatus(bridge.base, "//?k%5C=secret")).toBe(404);
    expect(await rawStatus(bridge.base, "/%E0%A4%A")).toBe(400);
    expect((await bridge.get("/api/inbox")).status).toBe(200);
  });
});

function rawStatus(base: string, path: string): Promise<number | undefined> {
  const { hostname, port } = new URL(base);
  return new Promise((resolve, reject) => {
    request({ hostname, port, path }, (response) => {
      response.resume();
      resolve(response.statusCode);
    })
      .on("error", reject)
      .end();
  });
}
