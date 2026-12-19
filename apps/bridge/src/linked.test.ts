import { describe, expect, it } from "vitest";
import { Inbox, type ListedThread } from "./inbox.ts";
import { Notifications } from "./notifications.ts";
import { answerQuestion, readThreadView } from "./threads.ts";
import type { T3Client } from "./t3.ts";
import { widgetData } from "./widget.ts";

function thread(status: string, threadId = "same"): ListedThread {
  return { threadId, title: "Work", projectId: "p", itemCount: 1, updatedAt: new Date().toISOString(), status };
}

function fixture() {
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
  const notifications = new Notifications(undefined, () => {});
  notifications.bind("phone");
  const inbox = new Inbox(t3, 5000, (source) => notifications.sync(source));
  const alert = (...ids: string[]) => notifications.poll("phone", ids, !inbox.snapshot.error);
  return { t3, sources, links, calls, failed, inbox, alert };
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
