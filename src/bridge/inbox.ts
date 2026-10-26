import type { Attention, InboxEntry, InboxSnapshot } from "../shared/model.ts";
import type { T3Client } from "./t3.ts";

/** The `t3_thread_list` fields the inbox reads. */
export interface ListedThread {
  readonly threadId: string;
  readonly title: string;
  readonly status: string;
  readonly updatedAt: string;
  readonly itemCount: number;
}

interface Project {
  readonly id: string;
  readonly title: string;
}

const ORDER: ReadonlyArray<Attention> = ["question", "approval", "failed", "done", "running"];
// A G2 list holds at most 20 items.
export const INBOX_LIMIT = 20;

/** `hasQuestion` only matters for a waiting thread: MCP lists questions, never approvals. */
export function attentionFor(status: string, hasQuestion: boolean): Attention | null {
  switch (status) {
    case "waiting":
      return hasQuestion ? "question" : "approval";
    case "failed":
    case "interrupted":
    case "cancelled":
      return "failed";
    case "completed":
      return "done";
    case "preparing":
    case "queued":
    case "starting":
    case "running":
      return "running";
    default:
      return null;
  }
}

export function sortInbox(entries: ReadonlyArray<InboxEntry>): InboxEntry[] {
  return entries
    .toSorted(
      (left, right) =>
        ORDER.indexOf(left.attention) - ORDER.indexOf(right.attention) || right.updatedAt.localeCompare(left.updatedAt),
    )
    .slice(0, INBOX_LIMIT);
}

/**
 * Polls every unsettled, unsnoozed top-level thread. `t3_thread_list` is per project, and
 * an outside client has no "own" project, so each poll walks the project list.
 */
export class Inbox {
  #t3: T3Client;
  #intervalMs: number;
  #projects: { list: Project[]; fetchedAt: number } | undefined;
  #questions = new Map<string, { updatedAt: string; requestIds: string[] }>();
  #threads = new Map<string, ListedThread & { projectTitle: string }>();
  #listeners = new Set<(snapshot: InboxSnapshot) => void>();
  #timer: NodeJS.Timeout | undefined;
  #polling: Promise<void> | undefined;
  snapshot: InboxSnapshot = { entries: [], error: null };

  constructor(t3: T3Client, intervalMs: number) {
    this.#t3 = t3;
    this.#intervalMs = intervalMs;
  }

  start(): void {
    const tick = () => {
      void this.poll().finally(() => {
        this.#timer = setTimeout(tick, this.#intervalMs);
      });
    };
    tick();
  }

  stop(): void {
    clearTimeout(this.#timer);
  }

  subscribe(listener: (snapshot: InboxSnapshot) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  thread(threadId: string): (ListedThread & { projectTitle: string }) | undefined {
    return this.#threads.get(threadId);
  }

  entry(threadId: string): InboxEntry | undefined {
    return this.snapshot.entries.find((entry) => entry.threadId === threadId);
  }

  requestIds(threadId: string): string[] {
    return this.#questions.get(threadId)?.requestIds ?? [];
  }

  poll(): Promise<void> {
    this.#polling ??= this.#poll().finally(() => {
      this.#polling = undefined;
    });
    return this.#polling;
  }

  async #poll(): Promise<void> {
    try {
      const projects = await this.#projectList();
      const lists = await mapLimit(projects, 4, async (project) => {
        const result = await this.#t3.call<{ threads: ListedThread[] }>("t3_thread_list", {
          projectId: project.id,
          settled: false,
          snoozed: false,
          includeSubagents: false,
          limit: 50,
        });
        return result.threads.map((thread) => ({ ...thread, projectTitle: project.title }));
      });
      const threads = lists.flat();
      this.#threads = new Map(threads.map((thread) => [thread.threadId, thread]));
      for (const threadId of this.#questions.keys()) {
        if (!this.#threads.has(threadId)) this.#questions.delete(threadId);
      }
      const entries: InboxEntry[] = [];
      for (const thread of threads) {
        const requestIds = thread.status === "waiting" ? await this.#pendingQuestions(thread) : [];
        const attention = attentionFor(thread.status, requestIds.length > 0);
        if (!attention) continue;
        entries.push({
          threadId: thread.threadId,
          projectTitle: thread.projectTitle,
          title: thread.title,
          status: thread.status,
          attention,
          updatedAt: thread.updatedAt,
        });
      }
      this.#publish({ entries: sortInbox(entries), error: null });
    } catch (error) {
      console.error("Inbox poll failed:", error instanceof Error ? error.message : error);
      this.#publish({ entries: this.snapshot.entries, error: "Cannot reach T3" });
    }
  }

  async #projectList(): Promise<Project[]> {
    if (this.#projects && Date.now() - this.#projects.fetchedAt < 60_000) return this.#projects.list;
    const list: Project[] = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: { projects: Project[]; nextCursor: number | null } = await this.#t3.call("t3_project_list", {
        cursor,
        limit: 100,
      });
      list.push(...page.projects);
      cursor = page.nextCursor;
    }
    this.#projects = { list, fetchedAt: Date.now() };
    return list;
  }

  async #pendingQuestions(thread: ListedThread): Promise<string[]> {
    const cached = this.#questions.get(thread.threadId);
    if (cached?.updatedAt === thread.updatedAt) return cached.requestIds;
    const { requestIds } = await this.#t3.call<{ requestIds: string[] }>("t3_pending_request_list", {
      threadId: thread.threadId,
    });
    this.#questions.set(thread.threadId, { updatedAt: thread.updatedAt, requestIds });
    return requestIds;
  }

  #publish(snapshot: InboxSnapshot): void {
    if (JSON.stringify(snapshot) === JSON.stringify(this.snapshot)) return;
    this.snapshot = snapshot;
    for (const listener of this.#listeners) listener(snapshot);
  }
}

async function mapLimit<T, R>(items: ReadonlyArray<T>, limit: number, run: (item: T) => Promise<R>): Promise<R[]> {
  const results = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await run(items[index] as T);
    }
  };
  await Promise.all(Array.from({ length: Math.min(limit, items.length) }, worker));
  return results;
}
