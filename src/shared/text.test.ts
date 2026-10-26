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
  it("keeps every word across pages that fit the line budget", () => {
    const text = Array.from({ length: 120 }, (_, index) => `word${index}`).join(" ");
    const pages = paginate(text, 30, 4);
    expect(pages.length).toBeGreaterThan(1);
    for (const page of pages) {
      const rows = page.split("\n");
      expect(rows.length).toBeLessThanOrEqual(4);
      expect(rows.every((row) => row.length <= 30)).toBe(true);
    }
    expect(pages.join(" ").split(/\s+/)).toEqual(text.split(" "));
  });

  it("counts blank lines between paragraphs against the page", () => {
    const pages = paginate("One.\n\nTwo.\n\nThree.\n\nFour.", 40, 4);
    expect(pages).toEqual(["One.\n\nTwo.", "Three.\n\nFour."]);
  });

  it("breaks at a paragraph rather than mid-paragraph when one is near the end", () => {
    const pages = paginate("a\nb\nc\n\nd\ne\nf", 40, 5);
    expect(pages).toEqual(["a\nb\nc", "d\ne\nf"]);
  });

  it("hard-cuts words longer than a line", () => {
    expect(paginate("x".repeat(25), 10, 2)).toEqual([`${"x".repeat(10)}\n${"x".repeat(10)}`, "x".repeat(5)]);
  });

  it("returns one empty page for empty text", () => {
    expect(paginate("   ", 10, 4)).toEqual([""]);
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
