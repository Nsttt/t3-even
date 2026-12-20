import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { promisify } from "node:util";
import type { T3Client } from "./t3.ts";

const execute = promisify(execFile);
type Target = { threadId: string; environmentId?: string };
type Transcript = { text: string; engine: "Whisper" };
type QueueItem = { queuedRunId: string; text: string; truncated: boolean };
type Queued = { queuedRunId: string; activeRunId?: string | null; digest: string };
type Ticket = { scope: string } & ({ text: string } | Queued);
const digest = (text: string) => createHash("sha256").update(text).digest("hex");

async function threadState(t3: T3Client, target: Target) {
  const { thread } = await t3.call<{
    thread: { threadId: string; status: string; activeRunId?: string | null; readOnly?: boolean; archived?: boolean };
  }>("t3_thread_read", { ...target, limit: 1, runLimit: 1, maxCharsPerItem: 1 });
  return thread.threadId === target.threadId && !thread.readOnly && !thread.archived ? thread : null;
}

async function currentItem(t3: T3Client, target: Target, queuedRunId: string) {
  const entry = await t3.call<QueueItem>("t3_queue", { ...target, action: "read", queuedRunId });
  if (entry.queuedRunId !== queuedRunId || entry.truncated || !entry.text.trim())
    throw new Error("Cannot preview queue item");
  return entry;
}
export const MAX_AUDIO = 60 * 32000;

// Even G2 delivers 16 kHz mono, signed 16-bit little endian samples.
function wav(pcm: Buffer) {
  const header = Buffer.alloc(44);
  header.write("RIFF");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVEfmt ", 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16000, 24);
  header.writeUInt32LE(32000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}

async function runWhisper(file: string, dir: string) {
  // Use a private output file, never interpret CLI diagnostics as a message.
  await execute(
    "whisper",
    [file, "--model", "base", "--output_dir", dir, "--output_format", "txt", "--verbose", "False", "--fp16", "False"],
    { timeout: 60_000, killSignal: "SIGKILL", maxBuffer: 256 * 1024 },
  );
}

export async function transcribe(pcm: Buffer, run = runWhisper): Promise<Transcript> {
  const dir = await mkdtemp(join(tmpdir(), "t3-voice-"));
  const file = join(dir, "recording.wav");
  try {
    await writeFile(file, wav(pcm), { mode: 0o600 });
    await run(file, dir);
    const text = (await readFile(join(dir, "recording.txt"), "utf8")).trim();
    if (!text) throw new Error("No speech detected");
    return { text, engine: "Whisper" };
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export class Voice {
  #busy = false;
  #tickets = new Map<string, Ticket>();
  #transcribe: typeof transcribe;
  constructor(recognize: typeof transcribe = transcribe) {
    this.#transcribe = recognize;
  }

  #issue(ticket: Ticket) {
    const id = randomUUID();
    this.#tickets.set(id, ticket);
    setTimeout(() => this.#tickets.delete(id), 10 * 60_000).unref();
    return id;
  }

  async queue(t3: T3Client, target: Target, scope: string, cursor: number) {
    const list = await t3.call<{ items: QueueItem[]; nextCursor: number | null }>("t3_queue", {
      ...target,
      action: "list",
      cursor,
      limit: 1,
    });
    const first = list.items[0];
    if (!first) {
      if (cursor || list.nextCursor != null) throw new Error("Queue changed");
      return { queued: null };
    }
    const item = first.truncated ? await currentItem(t3, target, first.queuedRunId) : first;
    const thread = await threadState(t3, target);
    if (!thread?.activeRunId || !item.text.trim() || thread.activeRunId === item.queuedRunId)
      throw new Error("Queue unavailable");
    // Only the item currently displayed on the paired glasses is actionable.
    for (const [id, ticket] of this.#tickets) {
      if (ticket.scope === scope && "queuedRunId" in ticket) this.#tickets.delete(id);
    }
    const id = this.#issue({
      scope,
      queuedRunId: item.queuedRunId,
      activeRunId: thread.activeRunId,
      digest: digest(item.text),
    });
    return { queued: { id, text: item.text, nextCursor: list.nextCursor } };
  }

  async preview(scope: string, pcm: Buffer) {
    if (this.#busy || [...this.#tickets.values()].filter((t) => "text" in t).length >= 20) return null;
    this.#busy = true;
    try {
      const result = await this.#transcribe(pcm);
      if (!result.text.trim() || result.text.length > 8000) return null;
      const id = this.#issue({ scope, text: result.text });
      return { id, ...result };
    } finally {
      this.#busy = false;
    }
  }

  async act(t3: T3Client, target: Target, scope: string, id: string, action: string, draftId?: string) {
    const ticket = this.#tickets.get(id);
    if (!ticket || ticket.scope !== scope) return null;
    if (action === "cancel" && "text" in ticket) {
      this.#tickets.delete(id);
      return { delivery: "cancelled" };
    }
    let replacement: string | undefined;
    if (action === "replace" && "queuedRunId" in ticket && draftId) {
      const draft = this.#tickets.get(draftId);
      if (!draft || draft.scope !== scope || !("text" in draft)) return null;
      replacement = draft.text;
      this.#tickets.delete(draftId);
    } else if (action !== ("text" in ticket ? "send" : "steer")) return null;
    // Consume before any await. A repeated tap or a lost HTTP response must never replay a write.
    this.#tickets.delete(id);
    const thread = await threadState(t3, target);
    if (!thread) return null;
    if ("queuedRunId" in ticket) {
      if (
        !thread.activeRunId ||
        thread.activeRunId === ticket.queuedRunId ||
        (ticket.activeRunId && ticket.activeRunId !== thread.activeRunId)
      )
        return null;
      const current = await currentItem(t3, target, ticket.queuedRunId);
      if (digest(current.text) !== ticket.digest) return null;
      // Editing in place preserves the queue position and attachments. Never
      // cancel and resend, even if this run finishes during the recording.
      if (replacement) {
        await t3.call("t3_queue", { ...target, action: "edit", queuedRunId: ticket.queuedRunId, text: replacement });
        try {
          const updated = await currentItem(t3, target, ticket.queuedRunId);
          if (updated.text !== replacement) return { delivery: "edited" };
        } catch {
          return { delivery: "edited" };
        }
      }
      try {
        await t3.call("t3_queue", {
          ...target,
          action: "promote_to_steer",
          queuedRunId: ticket.queuedRunId,
          targetRunId: thread.activeRunId,
        });
      } catch (error) {
        if (replacement) return { delivery: "edited" };
        throw error;
      }
      return { delivery: "steered" };
    }
    // Queue starts immediately when idle. T3 decides atomically if a run has started in the meantime.
    const result = await t3.call<{ delivery: string; runId: string }>("t3_thread_send", {
      ...target,
      message: ticket.text,
      mode: thread.status === "waiting" ? "auto" : "queue",
      clientRequestId: id,
    });
    if (result.delivery === "queued" && result.runId) {
      this.#tickets.set(id, {
        scope,
        queuedRunId: result.runId,
        activeRunId: thread.activeRunId,
        digest: digest(ticket.text),
      });
    }
    return { delivery: result.delivery };
  }
}
