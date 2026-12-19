import { clip } from "@t3-even/shared/text";
import type { Attention, InboxEntry, InboxSnapshot } from "@t3-even/shared/model";
import type { Inbox } from "./inbox.ts";

const labels = { question: "Ask", approval: "Review", failed: "Failed", running: "Running", done: "Done" };

function label(value: string, length: number): string {
  return clip(value.replace(/[\p{Cc}\p{Cf}\s]+/gu, " ").trim(), length);
}

function row(entry?: InboxEntry): string {
  if (!entry) return "";
  if (entry.machine) {
    return `${labels[entry.attention]}  ${label(entry.machine, 10)} / ${label(entry.projectTitle, 10)} / ${label(entry.title, 16)}`;
  }
  return `${labels[entry.attention]}   ${label(entry.projectTitle, 11)} / ${label(entry.title, 20)}`;
}

function heading(snapshot: InboxSnapshot, syncedAt: number | null): string {
  if (snapshot.error) return "T3 offline";
  if (syncedAt === null) return "T3 connecting";
  const missing = snapshot.unavailable ?? [];
  if (missing.length === 1) return `T3 / ${label(missing[0]!, 12)} offline`;
  return missing.length ? `T3 / ${missing.length} offline` : "T3 Code";
}

export function widgetData({ entries, syncedAt, snapshot }: Pick<Inbox, "entries" | "syncedAt" | "snapshot">) {
  const count: Record<Attention, number> = { question: 0, approval: 0, failed: 0, running: 0, done: 0 };
  for (const entry of entries) count[entry.attention]++;
  // Keep the inbox's priority and recency, but show live work before completions.
  const rows = [...entries.filter((e) => e.attention !== "done"), ...entries.filter((e) => e.attention === "done")];
  return {
    sync: heading(snapshot, syncedAt),
    questions: `${count.question} question${count.question === 1 ? "" : "s"}`,
    approvals: `${count.approval} approval${count.approval === 1 ? "" : "s"}`,
    failed: `${count.failed} failed`,
    running: `${count.running} running`,
    done: `${count.done} completed`,
    first: row(rows[0]) || (syncedAt === null ? "Waiting for T3" : "Inbox clear"),
    second: row(rows[1]),
    third: row(rows[2]),
    fourth: row(rows[3]),
  };
}
