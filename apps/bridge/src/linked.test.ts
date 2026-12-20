import { describe, expect, it } from "vitest";
import { Inbox, type ListedThread } from "./inbox.ts";
import { Sessions } from "./sessions.ts";
import { Notifications } from "./notifications.ts";
import { answerQuestion, readThreadView } from "./threads.ts";
import type { T3Client } from "./t3.ts";
import { widgetData } from "./widget.ts";

function thread(status: string, threadId = "same"): ListedThread {
  return { threadId, title: "Work", projectId: "p", itemCount: 1, updatedAt: new Date().toISOString(), status };
}

function fixture(completions = false) {
  const sources: Record<string, ListedThread[]> = { local: [], remote: [], spare: [] };
  const links = [
    { environmentId: "remote", label: "Desktop", status: "reachable" },
    { environmentId: "spare", label: "Studio", status: "reachable" },
  ];
  const failed = new Set<string>();
  const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
  const t3 = {
    features: async () => ({ links: true, allProjects: true, pendingRequest: true }),
    call: async (name: string, args: Record<string, unknown>) => {
      const host = String(args.environmentId ?? "local");
      calls.push({ name, args });
      if (name === "t3_environment_read") return { label: "Laptop" };
      if (name === "t3_environment_links") {
        if (failed.has("links")) throw new Error("Cannot list peers");
        return { environmentId: "local", links };
      }
      if (failed.has(host)) throw new Error("Connection lost");
      if (name === "t3_project_list") return { projects: [{ id: "p", title: host + "App" }], nextCursor: null };
      if (name === "t3_thread_list") {
        if (!args.allProjects) throw new Error("Expected aggregated listing");
        const cursor = Number(args.cursor);
        const threads = sources[host]!;
        return {
          threads: threads.slice(cursor, cursor + 1),
          nextCursor: cursor + 1 < threads.length ? cursor + 1 : null,
        };
      }
      if (name === "t3_thread_read") return { items: [{ type: "assistant_message", text: host + " reply" }] };
      if (name === "t3_pending_request") {
        if (args.action === "list") return { requestIds: args.threadId === "approval" ? [] : ["shared-request"] };
        if (args.action === "read")
          return {
            requestId: args.requestId,
            questions: [{ id: "q", header: "Pick", question: host, options: [{ label: "A" }] }],
          };
        if (args.action === "respond") return { sequence: 1 };
      }
      throw new Error("Unexpected tool");
    },
  } as unknown as T3Client;
  const notifications = new Notifications(undefined, () => {}, { completions });
  notifications.bind("phone");
  const inbox = new Inbox(t3, 5000, (source) => notifications.sync(source));
  const alert = (...ids: string[]) => notifications.poll("phone", ids, !inbox.snapshot.error);
  return { t3, sources, links, calls, failed, inbox, alert, notifications };
}

describe("linked T3 machines", () => {
  it("counts paginated threads and routes matching thread, project and request IDs to the right machine", async () => {
    const { sources, t3, inbox, calls, alert } = fixture();
    sources.local = [thread("waiting")];
    sources.remote = [
      { ...thread("waiting"), updatedAt: new Date(Date.now() - 1000).toISOString() },
      thread("waiting", "approval"),
    ];
    sources.spare = [thread("completed")];
    await inbox.poll();
    const card = widgetData(inbox);
    expect(card).toMatchObject({
      sync: "T3 Code",
      questions: "2 questions",
      approvals: "1 approval",
      done: "1 completed",
    });
    expect(card.first).toContain("Laptop / localApp");
    expect(card.second).toContain("Desktop / remoteApp");
    expect(card.fourth).toContain("Studio");
    expect(inbox.snapshot.entries[1]?.projectTitle).toBe("Desktop / remoteApp");
    expect(new Set(inbox.entries.map((entry) => entry.threadId)).size).toBe(4);
    expect(alert().available).toBe(false);
    const remote = inbox.entries[1]!.threadId;
    expect(remote).toMatch(/^peer_[a-f0-9]+$/);
    const view = await readThreadView(t3, inbox, remote);
    expect(view.reply).toBe("remote reply");
    expect(view.question?.questions[0]?.question).toBe("remote");
    await answerQuestion(t3, inbox, remote, "shared-request", { q: "A" });
    await inbox.poll();
    expect(calls.filter((c) => c.args.action === "respond")).toEqual([
      {
        name: "t3_pending_request",
        args: {
          environmentId: "remote",
          threadId: "same",
          requestId: "shared-request",
          answers: { q: "A" },
          action: "respond",
        },
      },
    ]);
    expect((await readThreadView(t3, inbox, "same")).reply).toBe("local reply");
  });

  it("shows a partial warning, pauses peer alerts and keeps other machines usable", async () => {
    const { inbox, sources, alert, failed, links, t3, calls } = fixture();
    await inbox.poll();
    sources.remote = [thread("waiting")];
    await inbox.poll();
    const remote = inbox.entries[0]!.threadId;
    const queued = alert();
    expect(queued.available).toBe(true);
    failed.add("remote");
    sources.local = [thread("failed")];
    await inbox.poll();
    expect(widgetData(inbox)).toMatchObject({
      sync: "T3 / Desktop offline",
      failed: "1 failed",
      questions: "0 questions",
    });
    expect(inbox.snapshot.error).toBeNull();
    const local = alert();
    expect(local.description).toMatch(/failed/);
    expect(alert(local.id!).available).toBe(false);
    await expect(answerQuestion(t3, inbox, remote, "shared-request", { q: "A" })).rejects.toThrow("unavailable");
    expect(calls.some((c) => c.args.action === "respond")).toBe(false);
    failed.clear();
    await inbox.poll();
    expect(alert()).toEqual(queued);
    expect(alert(queued.id!).available).toBe(false);
    links[0]!.status = "unreachable";
    await inbox.poll();
    links[0]!.status = "reachable";
    await inbox.poll();
    expect(alert().available).toBe(false);
    expect(widgetData(inbox).sync).toBe("T3 Code");
  });

  it("seeds newly linked peers silently, deduplicates discovery and drops removed targets", async () => {
    const { inbox, sources, links, failed, alert } = fixture();
    const remote = links.shift()!;
    sources.remote = [thread("failed")];
    sources.local = [thread("running")];
    await inbox.poll();
    links.push(remote, remote);
    await inbox.poll();
    expect(inbox.entries).toHaveLength(2);
    expect(alert().available).toBe(false);
    sources.remote.push(thread("waiting", "new"));
    await inbox.poll();
    expect(alert().available).toBe(true);
    failed.add("links");
    await inbox.poll();
    expect(inbox.entries.map((e) => e.machine)).toEqual(["Laptop"]);
    expect(widgetData(inbox).sync).toBe("T3 / 2 offline");
    failed.clear();
    links.splice(1);
    await inbox.poll();
    expect(alert().available).toBe(false);
    expect(inbox.entries).toHaveLength(1);
  });

  it("keeps distinct notifications for identical questions and ignores background waits", async () => {
    const { inbox, sources, alert } = fixture();
    await inbox.poll();
    sources.local = [thread("waiting")];
    sources.remote = [thread("waiting")];
    sources.spare = [{ ...thread("waiting"), waitingForInput: false }];
    await inbox.poll();
    expect(widgetData(inbox)).toMatchObject({
      questions: "2 questions",
      approvals: "0 approvals",
      running: "1 running",
    });
    const first = alert();
    const second = alert(first.id!);
    expect(first.available && second.available).toBe(true);
    expect(second.id).not.toBe(first.id);
    expect(alert(second.id!).available).toBe(false);
  });
});

describe("All sessions on linked machines", () => {
  it("merges short pages by recency, keeps overlapping IDs distinct and targets the original host", async () => {
    const { inbox, t3, sources, links } = fixture();
    const sessions = new Sessions(inbox);
    const rows = (offset: number) =>
      Array.from({ length: 8 }, (_, index) => ({
        ...thread("completed", "item-" + index),
        updatedAt: new Date(200000 - (index * 2 + offset) * 1000).toISOString(),
      }));
    sources.local = rows(1);
    sources.remote = rows(0);
    const first = await sessions.list(t3, 0);
    expect(first.entries).toHaveLength(12);
    expect(first.entries.map((e) => e.machine)).toEqual(Array.from({ length: 6 }, () => ["Desktop", "Laptop"]).flat());
    expect(first.nextCursor).toBe(12);
    expect(first.entries[0]?.title).toMatch(/^\[Desktop\]/);
    expect(new Set(first.entries.map((e) => e.threadId)).size).toBe(12);
    expect((await sessions.read(t3, first.entries[0]!.threadId))?.reply).toBe("remote reply");
    expect((await sessions.read(t3, first.entries[1]!.threadId))?.reply).toBe("local reply");
    const second = await sessions.list(t3, 12);
    expect(second.entries).toHaveLength(4);
    expect(second.nextCursor).toBeNull();
    expect(new Set([...first.entries, ...second.entries].map((e) => e.threadId)).size).toBe(16);
    expect(await sessions.read(t3, first.entries[0]!.threadId)).toBeNull();
    links.splice(0, 1);
    expect(await sessions.read(t3, second.entries[0]!.threadId)).toBeNull();
    expect((await sessions.list(t3, 0)).entries).toHaveLength(8);
  });
  it("shows the remaining machines when a source is unavailable", async () => {
    const { inbox, t3, sources, failed } = fixture();
    const sessions = new Sessions(inbox);
    sources.local = [thread("completed")];
    sources.remote = [thread("completed")];
    failed.add("remote");
    const result = await sessions.list(t3, 0);
    expect(result.entries.map((e) => e.machine)).toEqual(["Laptop"]);
    expect(result.unavailable).toEqual(["Desktop"]);
  });
});

it("preserves pagination when one machine supplies the entire first screen", async () => {
  const { inbox, t3, sources, links } = fixture();
  links[0]!.label = "Studio";
  const sessions = new Sessions(inbox);
  sources.remote = Array.from({ length: 12 }, (_, index) => ({
    ...thread("completed", "remote-" + index),
    updatedAt: new Date(200000 - index * 1000).toISOString(),
  }));
  sources.local = [{ ...thread("running"), updatedAt: new Date(100000).toISOString() }];
  const first = await sessions.list(t3, 0);
  expect(first.entries.every((entry) => entry.title.startsWith("[Studio]"))).toBe(true);
  expect((await sessions.list(t3, first.nextCursor!)).entries.map((e) => e.machine)).toEqual(["Laptop"]);
  await inbox.poll();
  expect(inbox.snapshot.entries[0]?.title).toMatch(/^\[Studio\]/);
  expect(inbox.snapshot.entries.at(-1)?.machine).toBe("Laptop");
});

it("matches a recent alert to the correct machine even when local thread and request IDs are identical", async () => {
  const { inbox, sources, alert, notifications, failed } = fixture();
  sources.local = [thread("waiting")];
  await inbox.poll();
  sources.remote = [thread("waiting")];
  await inbox.poll();
  const remote = inbox.snapshot.entries.find((e) => e.machine === "Desktop")!;
  const sent = alert();
  expect(notifications.launch(inbox)).toEqual({ id: sent.id, threadId: remote.threadId, requestId: "shared-request" });
  failed.add("remote");
  await inbox.poll();
  expect(notifications.launch(inbox)).toBeUndefined();
});

it("offers each completed job separately, even for matching thread and run IDs across machines", async () => {
  const { inbox, sources, alert, notifications, links } = fixture(true);
  links[0]!.label = "Workstation";
  const job = (status: string) => ({ ...thread(status), latestRunId: "run" });
  sources.local = [job("running")];
  sources.remote = [job("running")];
  sources.spare = [job("completed")];
  await inbox.poll();
  expect(alert().available).toBe(false);
  sources.local = [job("completed")];
  sources.remote = [job("completed")];
  await inbox.poll();
  const first = alert();
  expect(first.available).toBe(true);
  const one = notifications.launch(inbox)?.threadId;
  expect(alert()).toEqual(first);
  const second = alert(first.id!);
  expect(second.available).toBe(true);
  expect(second.id).not.toBe(first.id);
  expect([first.title, second.title]).toEqual(["T3 Code", "T3 Code"]);
  const two = notifications.launch(inbox)?.threadId;
  expect(new Set([one, two])).toEqual(
    new Set(inbox.entries.filter((e) => e.machine !== "Studio").map((e) => e.threadId)),
  );
  expect(alert(second.id!).available).toBe(false);
  await inbox.poll();
  expect(alert().available).toBe(false);
});
