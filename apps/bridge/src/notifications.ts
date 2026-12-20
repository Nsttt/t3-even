import { createHash, randomUUID } from "node:crypto";
import type { InboxEntry, LaunchTarget } from "@t3-even/shared/model";
import type { Inbox } from "./inbox.ts";

const MAX_PENDING = 64;
const LAUNCH_WINDOW = 5 * 60_000;
const TTL = 15 * 60_000;
// Even accepts only one event per minute. A batch of completions can take
// longer to drain than an actionable question should remain on the glasses.
const COMPLETION_TTL = 90 * 60_000;
const descriptions = {
  done: "A thread finished. Open T3 Code to read the reply.",
  question: "A question is waiting. Open T3 Code to answer.",
  approval: "A tool needs approval. Review it in T3 Code.",
  failed: "A thread failed. Open T3 Code for details.",
};
type Kind = keyof typeof descriptions;

interface Alert {
  source?: string;
  key: string;
  kind: Kind;
  id: string;
  expires: number;
  offeredAt?: number;
}

export interface NotificationState {
  recipient: string;
  pending: Alert[];
  recent?: { id: string; key: string; until: number };
}

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

type Run = { working: boolean; id?: string | null };

function eventIds(inbox: Inbox, entry: InboxEntry) {
  if (entry.attention === "question") return inbox.requestIds(entry.threadId);
  const run = inbox.thread(entry.threadId)?.latestRunId;
  return [entry.attention === "done" ? (run ?? entry.updatedAt) : run];
}

/** One personal bridge, one currently paired recipient. Never persist titles, raw IDs or message text. */
export class Notifications {
  #state?: NotificationState;
  #save: (state: NotificationState) => void;
  #active = new Set<string>();
  #completions: boolean;
  #synced = false;
  #lastSync = 0;
  #runs = new Map<string, Run>();
  #online = new Set<string>();

  constructor(
    saved: NotificationState | undefined,
    save: (state: NotificationState) => void,
    options: { completions?: boolean } = {},
  ) {
    this.#completions = options.completions ?? false;
    this.#state = saved;
    this.#save = save;
  }

  bind(recipientId: string): void {
    const recipient = digest(recipientId);
    if (this.#state?.recipient === recipient) return;
    this.#commit({ recipient, pending: [] });
  }

  clearLaunch(): void {
    if (this.#state?.recent) this.#commit({ ...this.#state, recent: undefined });
  }

  launch(inbox: Inbox): LaunchTarget | undefined {
    const recent = this.#state?.recent;
    if (!recent || Date.now() >= recent.until || !this.#synced || inbox.snapshot.error) return;
    // Recompute against the visible inbox. Never extrapolate from queue order or a title.
    for (const entry of inbox.snapshot.entries) {
      const { attention: kind, threadId } = entry;
      if (kind === "done" && !this.#completions) continue;
      if (kind === "running" || (kind === "failed" && entry.status !== "failed")) continue;
      for (const id of eventIds(inbox, entry)) {
        if (digest(JSON.stringify([kind, threadId, id])) === recent.key) {
          return { id: recent.id, threadId, ...(kind === "question" && id ? { requestId: id } : {}) };
        }
      }
    }
  }

  sync(inbox: Inbox): void {
    this.#synced = false;
    const active = new Set<string>();
    const online = new Set(Array.from(inbox.online, digest));
    const offline = new Set(Array.from(inbox.offline, digest));
    const now = Date.now();
    const added: Alert[] = [];
    const runs = new Map<string, Run>();
    for (const entry of inbox.entries) {
      const kind = entry.attention;
      if (!this.#completions && (kind === "running" || kind === "done")) continue;
      const thread = inbox.thread(entry.threadId);
      const id = thread?.latestRunId;
      const prior = this.#runs.get(entry.threadId);
      if (this.#completions)
        runs.set(entry.threadId, { id, working: kind === "running" || kind === "question" || kind === "approval" });
      // Include jobs that start and finish between polls, but never replay a
      // historical completion just because the thread became visible again.
      if (kind === "done") {
        const newRun = prior
          ? prior.working || (prior.id && id && prior.id !== id)
          : thread?.createdAt && Date.parse(thread.createdAt) >= this.#lastSync;
        if (!newRun) continue;
      }
      if (kind === "running" || (kind === "failed" && entry.status !== "failed")) continue;
      // Waiting approvals have no visible request ID in MCP. A new run or a transition
      // back to waiting starts another event. Title/timestamp edits alone do not.
      const source = digest(thread?.environmentId ?? "");
      for (const id of eventIds(inbox, entry)) {
        const key = digest(JSON.stringify([kind, entry.threadId, id]));
        if (active.has(key)) continue;
        active.add(key);
        const expires = Math.min(now, Date.parse(entry.updatedAt)) + (kind === "done" ? COMPLETION_TTL : TTL);
        if (this.#state && this.#online.has(source) && !this.#active.has(key) && expires > now) {
          added.push({ source, key, kind, id: randomUUID(), expires });
        }
      }
    }
    // First successful sync after startup only reconciles durable, unacknowledged events.
    if (this.#state) {
      // Pause unacknowledged alerts for unreachable peers until they can be reconciled.
      const pending = this.#state.pending.filter((event) => {
        if (event.kind === "done" && !this.#completions) return false;
        const source = event.source ?? digest("");
        // A finished run remains a distinct event even after a new turn starts.
        return (
          event.expires > now &&
          (active.has(event.key) || offline.has(source) || (event.kind === "done" && online.has(source)))
        );
      });
      if (pending.length !== this.#state.pending.length || added.length) {
        const queue = [...pending, ...added].sort((a, b) => Number(a.kind === "done") - Number(b.kind === "done"));
        this.#commit({ ...this.#state, pending: queue.slice(0, MAX_PENDING) });
      }
    }
    this.#runs = runs;
    this.#lastSync = now;
    this.#online = online;
    this.#active = active;
    this.#synced = true;
  }

  poll(recipientId: string, receivedIds: string[], online: boolean) {
    if (!this.#state || this.#state.recipient !== digest(recipientId)) return { available: false };
    const now = Date.now();
    const pending = this.#state.pending.filter((event) => event.expires > now && !receivedIds.includes(event.id));
    if (pending.length !== this.#state.pending.length) this.#commit({ ...this.#state, pending });
    const head = pending.find((event) => this.#online.has(event.source ?? digest("")));
    if (!online || !this.#synced || !head) return { available: false };
    // The ACK comes on a later poll and is not a tap. Retries must not extend the launch window.
    if (head.offeredAt === undefined) {
      this.#commit({
        ...this.#state,
        pending: pending.map((event) => (event.id === head.id ? { ...event, offeredAt: now } : event)),
        recent: { id: head.id, key: head.key, until: now + LAUNCH_WINDOW },
      });
    }
    return { available: true, id: head.id, title: "T3 Code", description: descriptions[head.kind] };
  }

  #commit(state: NotificationState): void {
    this.#save(state);
    this.#state = state;
  }
}
