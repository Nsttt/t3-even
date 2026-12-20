import { getTextWidth } from "@evenrealities/pretext";
import type { ThreadView } from "@t3-even/shared/model";
import { plainText } from "@t3-even/shared/text";

// Fixed bands on the lens. Leave a little room around the eight 27px firmware rows.
export const TOP = 32,
  BOTTOM = 27,
  ROWS = 8,
  TEXT_WIDTH = 560;
export const BODY_HEIGHT = 27 * ROWS;
export const BODY_Y = TOP + Math.floor((288 - TOP - BOTTOM - BODY_HEIGHT) / 2);
export function readingText(view: ThreadView) {
  const reply = plainText(view.reply ?? "");
  const question = view.question?.questions[0]?.question;
  if (question) return question + (reply && !reply.includes(question) ? "\n\n" + reply : "");
  const approval = view.entry.attention === "approval" ? "Approve in T3.\n\n" : "";
  return approval + (reply || plainText(view.prompt ?? "") || "No reply yet.");
}

export function wrapLines(text: string, width: number, measure: (s: string) => number = getTextWidth) {
  const lines: string[] = [];
  for (const paragraph of text.split("\n")) {
    let line = "";
    for (const word of paragraph.trim().split(/\s+/)) {
      const next = line ? line + " " + word : word;
      if (measure(next) <= width) {
        line = next;
        continue;
      }
      if (line) lines.push(line);
      line = "";
      // Split long URLs and code at code point boundaries.
      for (const char of word) {
        if (line && measure(line + char) > width) {
          lines.push(line);
          line = "";
        }
        line += char;
      }
    }
    lines.push(line);
  }
  return lines;
}

export type Reading = { text: string; last: number; line: number; native: boolean };
export function readingWindow(text: string, requested: number): Reading {
  // An upgrade is limited to 2,000 characters. Use the native scroll surface
  // whenever possible. Its boundary events are not a request for another page.
  if (new TextEncoder().encode(text).length <= 1900) return { text, last: 0, line: 0, native: true };
  const lines = wrapLines(text, TEXT_WIDTH - 14);
  const last = Math.max(0, lines.length - ROWS);
  const line = Math.min(last, Math.max(0, requested));
  return { text: lines.slice(line, line + ROWS).join("\n"), last, line, native: false };
}
