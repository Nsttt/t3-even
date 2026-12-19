import { createHash, randomUUID } from "node:crypto";
import type { Inbox } from "./inbox.ts";

const MAX_PENDING = 64;
const TTL = 15 * 60_000;
const descriptions = {
  question: "A question is waiting. Open the inbox to answer.",
  approval: "A tool needs approval. Review it in T3 Code.",
  failed: "A thread failed. Check T3 Code for details.",
};
type Kind = keyof typeof descriptions;

interface Alert {
  source?: string;
  key: string;
  kind: Kind;
  id: string;
  expires: number;
}

export interface NotificationState {
  recipient: string;
  pending: Alert[];
}

export function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

/** One personal bridge, one currently paired recipient. Never persist titles, raw IDs or message text. */
export class Notifications {
  #state?: NotificationState;
  #save: (state: NotificationState) => void;
  #active = new Set<string>();
  #synced = false;
  #online = new Set<string>();

  constructor(saved: NotificationState | undefined, save: (state: NotificationState) => void) {
    this.#state = saved;
    this.#save = save;
  }

  bind(recipientId: string): void {
    const recipient = digest(recipientId);
    if (this.#state?.recipient === recipient) return;
    this.#commit({ recipient, pending: [] });
  }

  sync(inbox: Inbox): void {
    this.#synced = false;
    const active = new Set<string>();
    const online = new Set(Array.from(inbox.online, digest));
    const offline = new Set(Array.from(inbox.offline, digest));
    const now = Date.now();
    const added: Alert[] = [];
    for (const entry of inbox.entries) {
      const kind = entry.attention;
      if (kind === "running" || kind === "done" || (kind === "failed" && entry.status !== "failed")) continue;
      // Waiting approvals have no visible request ID in MCP. A new run or a transition
      // back to waiting starts another event. Title/timestamp edits alone do not.
      const source = digest(inbox.thread(entry.threadId)?.environmentId ?? "");
      const ids = kind === "question" ? inbox.requestIds(entry.threadId) : [inbox.thread(entry.threadId)?.latestRunId];
      for (const id of ids) {
        const key = digest(JSON.stringify([kind, entry.threadId, id]));
        if (active.has(key)) continue;
        active.add(key);
        const expires = Math.min(now, Date.parse(entry.updatedAt)) + TTL;
        if (this.#state && this.#online.has(source) && !this.#active.has(key) && expires > now) {
          added.push({ source, key, kind, id: randomUUID(), expires });
        }
      }
    }
    // First successful sync after startup only reconciles durable, unacknowledged events.
    if (this.#state) {
      // Pause unacknowledged alerts for unreachable peers until they can be reconciled.
      const pending = this.#state.pending.filter(
        (event) => event.expires > now && (active.has(event.key) || offline.has(event.source ?? digest(""))),
      );
      if (pending.length !== this.#state.pending.length || added.length) {
        this.#commit({ ...this.#state, pending: [...pending, ...added].slice(0, MAX_PENDING) });
      }
    }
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
    return { available: true, id: head.id, title: "T3 Code", description: descriptions[head.kind] };
  }

  #commit(state: NotificationState): void {
    this.#save(state);
    this.#state = state;
  }
}
