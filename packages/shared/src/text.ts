import type { ThreadEntry, ThreadState } from "./model.ts";

// The G2 firmware font silently drops glyphs it lacks (no "…", "•" or "✓"), so stick to ones it has.
export const GLYPH: Record<ThreadState, string> = {
  question: "◆",
  approval: "▲",
  failed: "×",
  done: "●",
  running: "◐",
  idle: "·",
};

export const LIST_ITEM_MAX = 64;

export function clip(text: string, max: number): string {
  const chars = Array.from(text);
  if (chars.length <= max) return text;
  return `${chars
    .slice(0, Math.max(0, max - 3))
    .join("")
    .trimEnd()}...`;
}

/** Markdown reads badly on a 576x288 monochrome lens; keep the words, drop the syntax. */
export function plainText(markdown: string): string {
  return markdown
    .replace(/```[^\n]*\n([\s\S]*?)```/g, "$1")
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/`([^`\n]+)`/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^(\s*)[*+•]\s+/gm, "$1- ")
    .replace(/^\s*>\s?/gm, "")
    .replace(/\|/g, " ")
    .replace(/[ \t]+\n/g, "\n")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Splits text into pages of at most `lines` display lines, wrapping words at `width` characters.
 * Counting lines, not characters, keeps blank lines between paragraphs from pushing text off the lens.
 */
export function paginate(text: string, width: number, lines: number): string[] {
  const rows = text
    .trim()
    .split("\n")
    .flatMap((line) => wrap(line, width));
  const pages: string[] = [];
  let start = 0;
  while (start < rows.length) {
    let end = Math.min(start + lines, rows.length);
    if (end < rows.length) {
      const blank = rows.lastIndexOf("", end);
      if (blank > start + lines / 2) end = blank;
    }
    pages.push(rows.slice(start, end).join("\n").trimEnd());
    start = end;
    while (rows[start] === "") start++;
  }
  return pages.length > 0 ? pages : [""];
}

function wrap(line: string, width: number): string[] {
  const rows: string[] = [];
  let row = "";
  for (let word of line.trimEnd().split(" ")) {
    while (word.length > width) {
      if (row) rows.push(row);
      row = "";
      rows.push(word.slice(0, width));
      word = word.slice(width);
    }
    if (row && row.length + 1 + word.length > width) {
      rows.push(row);
      row = word;
    } else {
      row = row ? `${row} ${word}` : word;
    }
  }
  rows.push(row);
  return rows;
}

export function inboxLabel(entry: ThreadEntry): string {
  const suffix = entry.projectTitle ? ` · ${entry.projectTitle}` : "";
  const prefix = `${GLYPH[entry.attention]} `;
  const titleBudget = LIST_ITEM_MAX - prefix.length - Math.min(suffix.length, 20);
  return clip(`${prefix}${clip(entry.title, titleBudget)}${clip(suffix, 20)}`, LIST_ITEM_MAX);
}

export function relativeTime(iso: string, nowMs: number): string {
  const seconds = Math.max(0, Math.round((nowMs - Date.parse(iso)) / 1000));
  if (!Number.isFinite(seconds)) return "";
  if (seconds < 60) return "now";
  if (seconds < 3600) return `${Math.floor(seconds / 60)}m`;
  if (seconds < 86_400) return `${Math.floor(seconds / 3600)}h`;
  return `${Math.floor(seconds / 86_400)}d`;
}
