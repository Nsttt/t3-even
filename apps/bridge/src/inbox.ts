import { createHash } from "node:crypto";
import type { Attention, InboxEntry, InboxSnapshot, ProjectEntry, ThreadEntry } from "@t3-even/shared/model";
import { pendingRequest, type T3Client } from "./t3.ts";

/** The `t3_thread_list` fields the inbox reads. */
export interface ListedThread {
  readonly threadId: string;
  readonly title: string;
  readonly projectId?: string;
  readonly waitingForInput?: boolean;
  readonly status: string;
  readonly updatedAt: string;
  readonly itemCount: number;
  readonly latestRunId?: string | null;
  readonly pendingRequestCount?: number;
}

interface Project {
  readonly id: string;
  readonly title: string;
}

const ORDER: ReadonlyArray<Attention> = ["question", "approval", "failed", "done", "running"];
// A G2 list holds at most 20 items.
export const INBOX_LIMIT = 20;
// Browsing keeps one row for "new thread", like the inbox keeps one for "projects".
export const BROWSE_LIMIT = INBOX_LIMIT - 1;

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

export function sortInbox(entries: ReadonlyArray<InboxEntry>, limit = INBOX_LIMIT): InboxEntry[] {
  return entries
    .toSorted(
      (left, right) =>
        ORDER.indexOf(left.attention) - ORDER.indexOf(right.attention) || right.updatedAt.localeCompare(left.updatedAt),
    )
    .slice(0, limit);
}

interface Source {
  environmentId?: string;
  label?: string;
  status?: string;
}

interface ThreadInfo extends ListedThread {
  environmentId?: string;
  requestIds: string[];
}

// Only opaque, URL-safe handles leave the bridge for linked machines. The
// native thread id alone is ambiguous when two machines have the same id.
function handle(source: Source, threadId: string): string {
  if (!source.environmentId && /^[a-zA-Z0-9:_-]{1,200}$/.test(threadId) && !threadId.startsWith("peer_"))
    return threadId;
  return (
    "peer_" +
    createHash("sha256")
      .update(JSON.stringify([source.environmentId, threadId]))
      .digest("hex")
  );
}

export class Inbox {
  #t3: T3Client;
  #intervalMs: number;
  #projects = new Map<string, { list: Project[]; fetchedAt: number }>();
  #localLabel?: string;
  #links: Source[] = [];
  #threads = new Map<string, ThreadInfo>();
  #sourceList: Source[] = [];
  // Only handles the phone was shown may be read or prompted, so browsing registers them here.
  #browsedProjects = new Map<string, { source: Source; project: Project }>();
  #browsed = new Map<string, { info: ThreadInfo; entry: ThreadEntry }>();
  online = new Set<string>();
  offline = new Set<string>();
  #listeners = new Set<(snapshot: InboxSnapshot) => void>();
  #timer: NodeJS.Timeout | undefined;
  #polling: Promise<void> | undefined;
  // The Dashboard needs the entire inbox, even when the interactive list is full.
  entries: readonly InboxEntry[] = [];
  syncedAt: number | null = null;
  #onSync: (inbox: Inbox) => void;
  snapshot: InboxSnapshot = { entries: [], error: null };

  constructor(t3: T3Client, intervalMs: number, onSync: (inbox: Inbox) => void = () => {}) {
    this.#t3 = t3;
    this.#intervalMs = intervalMs;
    this.#onSync = onSync;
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

  thread(threadId: string): ThreadInfo | undefined {
    return this.#threads.get(threadId) ?? this.#browsed.get(threadId)?.info;
  }

  entry(threadId: string): ThreadEntry | undefined {
    return this.snapshot.entries.find((entry) => entry.threadId === threadId) ?? this.#browsed.get(threadId)?.entry;
  }

  requestIds(threadId: string): string[] {
    return this.thread(threadId)?.requestIds ?? [];
  }

  /** Projects on every machine that answered the last poll. */
  async projects(): Promise<ProjectEntry[]> {
    const signal = AbortSignal.timeout(5000);
    const sources = this.#sourceList.filter((source) => this.online.has(source.environmentId ?? ""));
    const lists = await Promise.allSettled(
      sources.map(async (source) => ({ source, list: await this.#projectList(source.environmentId, signal) })),
    );
    const known = new Map<string, { source: Source; project: Project }>();
    const projects: ProjectEntry[] = [];
    for (const result of lists) {
      if (result.status === "rejected") continue;
      const { source, list } = result.value;
      for (const project of list) {
        const projectId = handle(source, project.id);
        known.set(projectId, { source, project });
        projects.push({ projectId, title: project.title, ...(source.label ? { machine: source.label } : {}) });
      }
    }
    if (!known.size && lists.length) throw new Error("No T3 environment available");
    this.#browsedProjects = known;
    return projects;
  }

  hasProject(projectId: string): boolean {
    return this.#browsedProjects.has(projectId);
  }

  /** Recent threads in one project, settled or not, newest first. */
  async projectThreads(projectId: string): Promise<ThreadEntry[]> {
    const known = this.#browsedProjects.get(projectId);
    if (!known) throw new Error("Project unavailable");
    const { source, project } = known;
    const signal = AbortSignal.timeout(5000);
    const result = await this.#t3.call<{ threads: ListedThread[] }>(
      "t3_thread_list",
      {
        ...(source.environmentId ? { environmentId: source.environmentId } : {}),
        projectId: project.id,
        includeSubagents: false,
        limit: BROWSE_LIMIT,
      },
      signal,
    );
    const browsed = new Map<string, { info: ThreadInfo; entry: ThreadEntry }>();
    for (const listed of result.threads.slice(0, BROWSE_LIMIT)) {
      const { id, info, attention } = await this.#describe(source, { ...listed, projectId: project.id }, signal);
      browsed.set(id, { info, entry: toEntry(source, id, listed, attention ?? "idle", project.title) });
    }
    this.#browsed = browsed;
    return [...browsed.values()].map(({ entry }) => entry);
  }

  /** Where `t3_thread_launch` should start a thread for a browsed project. */
  projectTarget(projectId: string) {
    const known = this.#browsedProjects.get(projectId);
    if (!known) throw new Error("Project unavailable");
    return known.source.environmentId
      ? { environmentId: known.source.environmentId, projectId: known.project.id }
      : { projectId: known.project.id };
  }

  poll(): Promise<void> {
    this.#polling ??= this.#poll().finally(() => {
      this.#polling = undefined;
    });
    return this.#polling;
  }

  target(id: string) {
    const thread = this.thread(id);
    if (!thread) throw new Error("Thread unavailable");
    return thread.environmentId
      ? { environmentId: thread.environmentId, threadId: thread.threadId }
      : { threadId: thread.threadId };
  }

  async #sources(): Promise<Source[]> {
    const { links } = await this.#t3.features();
    if (!links) return [{}];
    if (!this.#localLabel) {
      this.#localLabel = (
        await this.#t3.call<{ label: string }>("t3_environment_read", {}, AbortSignal.timeout(3000)).catch(() => null)
      )?.label;
    }
    const local = { label: this.#localLabel ?? "Local" };
    try {
      const result = await this.#t3.call<{ environmentId: string; links: Source[] }>(
        "t3_environment_links",
        {},
        AbortSignal.timeout(5000),
      );
      const peers = new Map<string, Source>();
      for (const link of result.links) {
        if (link.environmentId && link.environmentId !== result.environmentId) peers.set(link.environmentId, link);
      }
      this.#links = [...peers.values()];
      return [local, ...this.#links];
    } catch {
      // Never use a stale link to read a machine whose authorization may have changed.
      const lost = this.#links.length ? this.#links : [{ environmentId: "unknown", label: "Links" }];
      return [local, ...lost.map((link) => ({ ...link, status: "unreachable" }))];
    }
  }

  async #poll(): Promise<void> {
    try {
      const sources = await this.#sources();
      this.#sourceList = sources;
      const results = await Promise.allSettled(sources.map((source) => this.#readSource(source)));
      const threads = new Map<string, ThreadInfo>();
      const entries: InboxEntry[] = [];
      const unavailable: string[] = [];
      this.online = new Set();
      this.offline = new Set();
      for (const [index, result] of results.entries()) {
        const source = sources[index]!;
        const machine = source.environmentId ?? "";
        if (result.status === "rejected") {
          this.offline.add(machine);
          unavailable.push(source.label ?? "T3");
          continue;
        }
        this.online.add(machine);
        for (const [id, thread] of result.value.threads) threads.set(id, thread);
        entries.push(...result.value.entries);
      }
      for (const id of this.#projects.keys()) if (!this.online.has(id)) this.#projects.delete(id);
      this.#threads = threads;
      if (!this.online.size) throw new Error("No T3 environment available");
      this.entries = sortInbox(entries, entries.length);
      this.syncedAt = Date.now();
      // Existing installed plugins already display the project suffix.
      const interactive = this.entries
        .slice(0, INBOX_LIMIT)
        .map((entry) =>
          entry.machine ? { ...entry, projectTitle: entry.machine + " / " + entry.projectTitle } : entry,
        );
      this.#publish({ entries: interactive, error: null, ...(unavailable.length ? { unavailable } : {}) });
    } catch {
      this.#threads.clear();
      console.error("Inbox poll failed. Check T3 connectivity and sign-in.");
      this.#publish({ entries: this.snapshot.entries, error: "Cannot reach T3" });
      return;
    }
    try {
      this.#onSync(this);
    } catch {
      console.error("Could not update the notification queue. Check bridge storage.");
    }
  }

  async #readSource(source: Source) {
    if (source.status && source.status !== "reachable") throw new Error("Machine offline");
    const { environmentId } = source;
    const target = environmentId ? { environmentId } : {};
    const signal = AbortSignal.timeout(5000);
    const projects = await this.#projectList(environmentId, signal);
    const titles = new Map(projects.map((p) => [p.id, p.title]));
    const all = (await this.#t3.features()).allProjects;
    const lists = await mapLimit(all ? [undefined] : projects, 4, async (project) => {
      const list: ListedThread[] = [];
      let cursor: number | null = 0;
      while (cursor !== null) {
        const result: { threads: ListedThread[]; nextCursor?: number | null } = await this.#t3.call(
          "t3_thread_list",
          {
            ...target,
            ...(project ? { projectId: project.id } : { allProjects: true }),
            settled: false,
            snoozed: false,
            includeSubagents: false,
            limit: 50,
            cursor,
          },
          signal,
        );
        list.push(...result.threads.map((thread) => ({ ...thread, projectId: thread.projectId ?? project?.id })));
        cursor = result.nextCursor ?? null;
      }
      return list;
    });
    const unique = new Map(lists.flat().map((thread) => [thread.threadId, thread]));
    const entries: InboxEntry[] = [];
    const threads = new Map<string, ThreadInfo>();
    for (const thread of unique.values()) {
      const { id, info, attention } = await this.#describe(source, thread, signal);
      if (!attention) continue;
      threads.set(id, info);
      entries.push(
        toEntry(
          source,
          id,
          thread,
          attention,
          titles.get(thread.projectId ?? "") ?? (thread.projectId ? "Project" : "Scratch"),
        ),
      );
    }
    return { threads, entries };
  }

  async #describe(source: Source, thread: ListedThread, signal: AbortSignal) {
    const { environmentId } = source;
    const id = handle(source, thread.threadId);
    const waiting = thread.waitingForInput ?? (thread.status === "waiting" && thread.pendingRequestCount !== 0);
    let requestIds: string[] = [];
    if (waiting) {
      const cached = this.thread(id);
      requestIds =
        cached?.updatedAt === thread.updatedAt && (cached.waitingForInput ?? cached.status === "waiting")
          ? cached.requestIds
          : (
              await pendingRequest<{ requestIds: string[] }>(
                this.#t3,
                "list",
                { ...(environmentId ? { environmentId } : {}), threadId: thread.threadId },
                signal,
              )
            ).requestIds;
    }
    const attention = waiting
      ? attentionFor("waiting", requestIds.length > 0)
      : attentionFor(thread.status === "waiting" ? "running" : thread.status, false);
    const info: ThreadInfo = { ...thread, requestIds, ...(environmentId ? { environmentId } : {}) };
    return { id, info, attention };
  }

  async #projectList(environmentId: string | undefined, signal: AbortSignal): Promise<Project[]> {
    const key = environmentId ?? "";
    const cached = this.#projects.get(key);
    if (cached && Date.now() - cached.fetchedAt < 60_000) return cached.list;
    const list: Project[] = [];
    let cursor: number | null = 0;
    while (cursor !== null) {
      const page: { projects: Project[]; nextCursor: number | null } = await this.#t3.call(
        "t3_project_list",
        {
          ...(environmentId ? { environmentId } : {}),
          cursor,
          limit: 100,
        },
        signal,
      );
      list.push(...page.projects.map(({ id, title }) => ({ id, title })));
      cursor = page.nextCursor ?? null;
    }
    this.#projects.set(key, { list, fetchedAt: Date.now() });
    return list;
  }

  #publish(snapshot: InboxSnapshot): void {
    if (JSON.stringify(snapshot) === JSON.stringify(this.snapshot)) return;
    this.snapshot = snapshot;
    for (const listener of this.#listeners) listener(snapshot);
  }
}

function toEntry<A extends ThreadEntry["attention"]>(
  source: Source,
  threadId: string,
  thread: ListedThread,
  attention: A,
  projectTitle: string,
): ThreadEntry & { attention: A } {
  return {
    threadId,
    projectTitle,
    title: thread.title,
    status: thread.status,
    attention,
    updatedAt: thread.updatedAt,
    ...(source.label ? { machine: source.label } : {}),
  };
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
