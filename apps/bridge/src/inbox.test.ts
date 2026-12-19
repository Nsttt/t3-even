import { describe, expect, it } from "vitest";
import type { InboxEntry } from "@t3-even/shared/model";
import { attentionFor, INBOX_LIMIT, sortInbox } from "./inbox.ts";

const entry = (threadId: string, attention: InboxEntry["attention"], updatedAt: string): InboxEntry => ({
  threadId,
  projectTitle: "p",
  title: threadId,
  status: "x",
  attention,
  updatedAt,
});

describe("attentionFor", () => {
  it("tells an answerable question from an approval only MCP cannot list", () => {
    expect(attentionFor("waiting", true)).toBe("question");
    expect(attentionFor("waiting", false)).toBe("approval");
  });

  it("leaves idle and rolled-back threads out of the inbox", () => {
    expect(attentionFor("idle", false)).toBeNull();
    expect(attentionFor("rolled_back", false)).toBeNull();
    expect(attentionFor("interrupted", false)).toBe("failed");
  });
});

describe("sortInbox", () => {
  it("puts what needs you first, then newest within each group", () => {
    const sorted = sortInbox([
      entry("running", "running", "2026-10-26T10:05:00Z"),
      entry("old-done", "done", "2026-10-26T09:00:00Z"),
      entry("approval", "approval", "2026-10-26T08:00:00Z"),
      entry("new-done", "done", "2026-10-26T10:00:00Z"),
      entry("question", "question", "2026-10-26T07:00:00Z"),
    ]);
    expect(sorted.map((item) => item.threadId)).toEqual(["question", "approval", "new-done", "old-done", "running"]);
  });

  it("keeps within the G2 list limit", () => {
    const many = Array.from({ length: 30 }, (_, index) =>
      entry(`t${index}`, "done", `2026-10-26T10:${String(index).padStart(2, "0")}:00Z`),
    );
    expect(sortInbox(many)).toHaveLength(INBOX_LIMIT);
  });
});
