import type { InboxEntry, SessionPage } from "@t3-even/shared/model";
import { attentionFor, handle, machineName, type Inbox, type ListedThread, type Source } from "./inbox.ts";
import type { T3Client } from "./t3.ts";
import { readMessages } from "./threads.ts";

const PAGE_SIZE = 12;
type Row = {
  entry: InboxEntry;
  target: { threadId: string; environmentId?: string };
  itemCount: number;
};

// Each machine has its own offset. A machine only advances by the number of
// rows it contributed to the merged page, even when all 12 came from a peer.
export class Sessions {
  #inbox: Inbox;
  #visible = new Map<string, Row>();
  #offsets = new Map<number, Map<string, number | null>>();

  constructor(inbox: Inbox) {
    this.#inbox = inbox;
  }

  async #batch(t3: T3Client, source: Source, start: number | null, signal: AbortSignal) {
    if (source.status && source.status !== "reachable") throw new Error("Machine offline");
    const target = source.environmentId ? { environmentId: source.environmentId } : {};
    const rows: Row[] = [];
    let cursor = start;
    while (cursor !== null && rows.length < PAGE_SIZE) {
      const page: { threads: ListedThread[]; nextCursor?: number | null } = await t3.call(
        "t3_thread_list",
        { ...target, allProjects: true, includeSubagents: false, cursor, limit: PAGE_SIZE - rows.length },
        signal,
      );
      for (const thread of page.threads) {
        const { threadId, title, status, updatedAt, itemCount } = thread;
        const label = source.label;
        const entry: InboxEntry = {
          threadId: handle(source, threadId),
          // Older clients render the history title directly and has no machine column.
          title: label ? "[" + machineName(label) + "] " + title : title,
          machine: label,
          status,
          updatedAt,
          projectTitle: "",
          attention: attentionFor(status, false) ?? "done",
        };
        rows.push({ entry, target: { ...target, threadId }, itemCount });
      }
      cursor = page.nextCursor != null && page.nextCursor > cursor && page.threads.length ? page.nextCursor : null;
    }
    return { rows, cursor };
  }

  async list(t3: T3Client, cursor: number): Promise<SessionPage> {
    const sources = await this.#inbox.sources();
    const offsets = cursor === 0 ? new Map<string, number | null>() : this.#offsets.get(cursor);
    if (!offsets) throw new Error("Refresh session list.");
    const signal = AbortSignal.timeout(10000);
    const batches = await Promise.allSettled(
      sources.map((source) => {
        const id = source.environmentId ?? "";
        return this.#batch(t3, source, offsets.has(id) ? offsets.get(id)! : 0, signal);
      }),
    );
    const unavailable: string[] = [];
    const rows = batches.flatMap((result, index) => {
      if (result.status === "fulfilled") return result.value.rows;
      unavailable.push(sources[index]?.label ?? "T3");
      return [];
    });
    if (unavailable.length === sources.length) throw new Error("No T3 environment available");
    const visible = rows.sort((a, b) => b.entry.updatedAt.localeCompare(a.entry.updatedAt)).slice(0, PAGE_SIZE);
    const next = new Map<string, number | null>();
    let more = false;
    for (const [index, source] of sources.entries()) {
      const id = source.environmentId ?? "";
      const result = batches[index]!;
      if (result.status === "rejected") {
        next.set(id, offsets.get(id) ?? 0);
        continue;
      }
      const used = visible.filter((row) => row.target.environmentId === source.environmentId).length;
      const position = used === result.value.rows.length ? result.value.cursor : (offsets.get(id) ?? 0) + used;
      next.set(id, position);
      if (position !== null) more = true;
    }
    this.#visible = new Map(visible.map((row) => [row.entry.threadId, row]));
    if (cursor === 0) this.#offsets.clear();
    const nextCursor = more && visible.length ? cursor + visible.length : null;
    if (nextCursor !== null) this.#offsets.set(nextCursor, next);
    return { entries: visible.map((row) => row.entry), nextCursor, ...(unavailable.length ? { unavailable } : {}) };
  }

  async visible(threadId: string) {
    const row = this.#visible.get(threadId);
    if (!row) return null;
    if (row.target.environmentId) {
      const sources = await this.#inbox.sources();
      if (!sources.some((s) => s.environmentId === row.target.environmentId && s.status === "reachable")) return null;
    }
    return row;
  }

  async read(t3: T3Client, threadId: string) {
    const row = await this.visible(threadId);
    if (!row) return null;
    return { entry: row.entry, ...(await readMessages(t3, row.target, row.itemCount)), question: null };
  }
}
