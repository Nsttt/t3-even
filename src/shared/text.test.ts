import { describe, expect, it } from "vitest";
import type { InboxEntry } from "./model.ts";
import { clip, inboxLabel, LIST_ITEM_MAX, paginate, plainText } from "./text.ts";

const entry = (overrides: Partial<InboxEntry> = {}): InboxEntry => ({
  threadId: "t1",
  projectTitle: "t3code",
  title: "Fix the mobile queue",
  status: "completed",
  attention: "done",
  updatedAt: "2026-10-26T10:00:00.000Z",
  ...overrides,
});

describe("paginate", () => {
  it("keeps every word across pages that fit the limit", () => {
    const text = Array.from({ length: 120 }, (_, index) => `word${index}`).join(" ");
    const pages = paginate(text, 100);
    expect(pages.every((page) => page.length <= 100)).toBe(true);
    expect(pages.join(" ").split(" ")).toEqual(text.split(" "));
  });

  it("breaks at a paragraph before a sentence or word", () => {
    const first = "First paragraph sentence one. Sentence two.";
    const pages = paginate(`${first}\n\nSecond paragraph that pushes past the limit.`, 60);
    expect(pages[0]).toBe(first);
  });

  it("hard-cuts text without breaks", () => {
    expect(paginate("x".repeat(25), 10)).toEqual(["x".repeat(10), "x".repeat(10), "x".repeat(5)]);
  });

  it("returns one empty page for empty text", () => {
    expect(paginate("   ", 10)).toEqual([""]);
  });
});

describe("plainText", () => {
  it("drops markdown syntax but keeps the words", () => {
    const markdown =
      "## Done\n\n**Fixed** the `queue` in [PR 12](https://x.y/12).\n\n* item\n\n```ts\nconst a = 1;\n```";
    expect(plainText(markdown)).toBe("Done\n\nFixed the queue in PR 12.\n\n- item\n\nconst a = 1;");
  });
});

describe("inboxLabel", () => {
  it("fits the G2 list item limit with glyph, title and project", () => {
    const label = inboxLabel(entry({ title: "A very long thread title ".repeat(6), attention: "question" }));
    expect(Array.from(label).length).toBeLessThanOrEqual(LIST_ITEM_MAX);
    expect(label.startsWith("◆ A very long")).toBe(true);
    expect(label.endsWith(" · t3code")).toBe(true);
  });

  it("clips with ASCII dots because the firmware font has no ellipsis", () => {
    expect(clip("abcdefghij", 6)).toBe("abc...");
  });
});
