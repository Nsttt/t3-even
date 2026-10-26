import type { Attention, InboxEntry } from "./model.ts";

// The G2 firmware font silently drops glyphs it lacks (no "…", "•" or "✓"), so stick to ones it has.
export const GLYPH: Record<Attention, string> = {
  question: "◆",
  approval: "▲",
  failed: "×",
  done: "●",
  running: "◐",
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

const BREAKS = ["\n\n", "\n", ". ", " "] as const;

/** Splits text into pages of at most `max` characters, preferring paragraph, line, sentence, then word breaks. */
export function paginate(text: string, max: number): string[] {
  const pages: string[] = [];
  let rest = text.trim();
  while (rest.length > max) {
    const window = rest.slice(0, max + 1);
    let cut = -1;
    for (const separator of BREAKS) {
      const index = window.lastIndexOf(separator);
      if (index >= max / 2) {
        cut = separator === ". " ? index + 1 : index;
        break;
      }
    }
    if (cut <= 0) cut = max;
    pages.push(rest.slice(0, cut).trimEnd());
    rest = rest.slice(cut).trimStart();
  }
  if (rest.length > 0 || pages.length === 0) pages.push(rest);
  return pages;
}

export function inboxLabel(entry: InboxEntry): string {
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
