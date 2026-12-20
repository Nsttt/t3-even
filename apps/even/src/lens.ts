import { getTextWidth, pxTruncate } from "@evenrealities/pretext";
import { GLYPH } from "@t3-even/shared/text";
import type { Attention, InboxEntry, ThreadView } from "@t3-even/shared/model";
import { currentQuestion, menuRows, type AppState, type Page } from "./screens.ts";
import { BOTTOM, TOP, readingText, readingWindow, wrapLines } from "./reader.ts";

export const tiles = [0, 1, 2, 3].map((i) => ({
  containerID: 3 + i,
  containerName: "lens" + i,
  width: 288,
  height: 144,
  xPosition: (i % 2) * 288,
  yPosition: i < 2 ? 0 : 144,
  zOrderIndex: i + 1,
}));
export type Frame = { images: string[]; header: string; body: string; footer?: string; last: number; line: number };
const labels: Record<Attention, string> = {
  question: "Needs reply",
  approval: "Needs approval",
  running: "Running",
  done: "Done",
  failed: "Stopped",
};
const machine = (e: InboxEntry) => e.machine ?? "";
const title = (e: InboxEntry) =>
  (e.machine ? e.title.replace(/^\[[^\]]+\] /, "") : e.title).replace(/\s+/g, " ").trim() || "Untitled";
const shade = (n: number) => "rgb(" + [n * 17, n * 17, n * 17].join(",") + ")";
function ago(iso: string) {
  const minutes = Math.floor((Date.now() - Date.parse(iso)) / 60000);
  if (!Number.isFinite(minutes)) return "";
  return minutes < 1
    ? "now"
    : minutes < 60
      ? minutes + "m"
      : minutes < 1440
        ? Math.floor(minutes / 60) + "h"
        : Math.floor(minutes / 1440) + "d";
}

export function createCanvas(width: number, height: number) {
  const el = document.createElement("canvas");
  el.width = width;
  el.height = height;
  return el;
}

// Voice transitions reuse the exact thread pixels and native scroll surface.
// The view object is immutable and replaced when the bridge returns a new reply.
const readers = new WeakMap<ThreadView, Frame>();
function threadFooter(state: AppState) {
  const recording = state.voice?.footer;
  const action = state.view?.question ? "Answer" : state.snapshot.canVoice ? "Record" : "Inbox";
  return columns(recording ?? action, recording ? "2×  Cancel" : "2×  Back", 527);
}

export function lensFrame(
  state: AppState,
  page: Page,
  selected: number,
  offset: number,
  illustratedInbox = false,
): Frame {
  let menu;
  if (state.screen.kind === "inbox" && !state.browsing && !state.needsPairing) {
    const rows = menuRows(state);
    if (rows.length) {
      menu = inboxModel(state, rows, selected);
      if (!illustratedInbox) return inboxFrame(menu);
    }
  }
  const reader = state.screen.kind === "thread" && state.voice?.body === undefined ? state.view : null;
  if (reader && (state.snapshot.canVoice || state.voice?.footer)) {
    const cached = readers.get(reader);
    if (cached && cached.line === offset) return { ...cached, footer: threadFooter(state) };
  }
  const surface = createCanvas(576, 288);
  const c = surface.getContext("2d")!;
  const frame: Frame = { images: [], header: " ", body: " ", last: 0, line: 0 };
  const rect = (x: number, y: number, w: number, h: number, v = 15, r = 0, b = 0) => {
    c.beginPath();
    c.roundRect(x + b / 2, y + b / 2, w - b, h - b, Math.max(0, r - b / 2));
    if (b) {
      c.lineWidth = b;
      c.strokeStyle = shade(v);
      c.stroke();
    } else {
      c.fillStyle = shade(v);
      c.fill();
    }
  };
  const line = (x: number, y: number, a: number, b: number, v = 15, w = 2) => {
    c.lineCap = "round";
    c.strokeStyle = shade(v);
    c.lineWidth = w;
    c.beginPath();
    c.moveTo(x, y);
    c.lineTo(a, b);
    c.stroke();
  };
  const font = (s: number, bold: boolean) => {
    c.font = (bold ? "700 " : "500 ") + s + "px sans-serif";
  };
  const measure = (str: string) => c.measureText(str).width;
  function text(str: string, x: number, y: number, s: number, max: number, v = 15, bold = false, right = false) {
    font(s, bold);
    const chars = Array.from(str);
    if (measure(str) > max) {
      let lo = 0,
        hi = chars.length;
      while (lo < hi) {
        const mid = Math.ceil((lo + hi) / 2);
        if (measure(chars.slice(0, mid).join("") + "…") <= max) lo = mid;
        else hi = mid - 1;
      }
      str = chars.slice(0, lo).join("") + "…";
    }
    c.textAlign = right ? "right" : "left";
    c.fillStyle = shade(v);
    c.fillText(str, x, y);
  }
  function pc(x: number, y: number, name: string) {
    if (!name) return;
    rect(x, y - 8, 19, 13, 12, 2, 2);
    rect(x - 2, y + 6, 23, 2, 12);
    text(name, x + 26, y + 6, 17, 75, 13, true);
  }
  function status(a: Attention, x: number, y: number, scale = 1) {
    c.save();
    c.translate(x, y);
    c.scale(scale, scale);
    if (a === "running") {
      for (let i = 0; i < 10; i++) {
        const angle = (i * Math.PI) / 5,
          dx = Math.cos(angle),
          dy = Math.sin(angle);
        line(7 * dx, 7 * dy, 11 * dx, 11 * dy, 6 + i, 3);
      }
    } else if (a === "done") {
      rect(-12, -12, 24, 24, 14, 12);
      line(-6, 0, -2, 4, 0, 3);
      line(-2, 4, 6, -5, 0, 3);
    } else {
      rect(-12, -11, 24, 21, 15, 6);
      rect(-7, 7, 5, 7, 15, 1);
      text(a === "question" ? "?" : "!", -5, 6, 18, 14, 0, true);
    }
    c.restore();
  }
  function bot(x: number, y: number, p: number, v = 15) {
    const pixels = [
      "     ##     ",
      "   ######   ",
      "  ########  ",
      " ##      ## ",
      "### #  # ###",
      "### #  # ###",
      " ##      ## ",
      "  ########  ",
      "   ##  ##   ",
    ];
    pixels.forEach((row, j) =>
      Array.from(row).forEach((ch, i) => {
        if (ch === "#") rect(x + i * p, y + j * p, p, p, v);
      }),
    );
  }
  function cover(entry: InboxEntry, x: number, y: number) {
    rect(x, y, 74, 76, 14, 10);
    const name = title(entry).toLowerCase();
    if (/video|film|youtube/.test(name)) {
      rect(x + 12, y + 29, 50, 31, 0, 4, 4);
      rect(x + 12, y + 26, 50, 8, 0);
      for (let i = 0; i < 3; i++) line(x + 22 + i * 14, y + 27, x + 18 + i * 14, y + 33, 14, 4);
      line(x + 15, y + 21, x + 58, y + 12, 0, 7);
      for (let i = 0; i < 3; i++) line(x + 20 + i * 14, y + 17 - 3 * i, x + 24 + i * 14, y + 23 - 3 * i, 14, 4);
      c.beginPath();
      c.moveTo(x + 32, y + 37);
      c.lineTo(x + 45, y + 45);
      c.lineTo(x + 32, y + 53);
      c.fillStyle = shade(0);
      c.fill();
    } else if (/analysis|report|metrics/.test(name)) {
      [14, 27, 39].forEach((h, i) => rect(x + 16 + i * 16, y + 55 - h, 10, h, 0, 2));
      rect(x + 12, y + 59, 50, 3, 0);
    } else if (/voice|audio|music/.test(name)) {
      [12, 24, 42, 25, 49, 20, 12].forEach((h, i) => rect(x + 14 + i * 7, y + 38 - h / 2, 4, h, 0, 2));
    } else bot(x + 13, y + 20, 4, 0);
  }
  function inbox({ heading, note, items, total }: ReturnType<typeof inboxModel>) {
    text(heading, 13, 32, 27, 260, 15, true);
    text(note, 554, 29, 18, 274, 13, true, true);
    let y = 49;
    for (const { entry: e, focus, label, index: i } of items) {
      if (focus) {
        rect(9, y, 550, 106, 15, 14, 3);
        if (e) {
          cover(e, 24, y + 15);
          status(e.attention, 125, y + 77, 0.89);
          text(labels[e.attention], 145, y + 84, 19, 152, 14, true);
          pc(311, y + 77, machine(e));
          text(ago(e.updatedAt), 514, y + 42, 17, 70, 12, false, true);
        } else {
          grid(36, y + 38);
          text("Tap to open", 116, y + 82, 19, 361, 11);
        }
        text(label, 115, y + 46, 29, e ? 319 : 398, 15, true);
        line(531, y + 45, 539, y + 53, 15, 3);
        line(539, y + 53, 531, y + 61, 15, 3);
        y += 109;
      } else {
        if (e) {
          status(e.attention, 31, y + 29, 0.95);
          pc(346, y + 29, machine(e));
          text(ago(e.updatedAt), 544, y + 36, 18, 86, 11, false, true);
        } else grid(21, y + 18);
        text(label, 57, y + 37, 22, e ? 274 : 472, 14, true);
        if (i + 1 !== selected && i < items.at(-1)!.index) rect(56, y + 56, 485, 2, 5);
        y += 58;
      }
    }
    if (total > 3) {
      const h = Math.max(16, Math.round((217 * 3) / total));
      rect(567, 51, 4, 217, 4, 2);
      rect(567, 51 + Math.round(((217 - h) * selected) / (total - 1)), 4, h, 14, 2);
    }
  }
  function grid(x: number, y: number) {
    for (let j = 0; j < 4; j++) rect(x + (j % 2) * 13, y + Math.floor(j / 2) * 13, 10, 10, 13, 2);
  }
  function heading() {
    const view = state.view!,
      e = view.entry;
    bot(9, 5, 2);
    text(title(e), 42, 23, 20, 268, 15, true);
    pc(319, 16, machine(e));
    status(e.attention, 426, 16, 0.72);
    text(labels[e.attention], 442, 22, 17, 129, 14, true);
    rect(9, TOP - 2, 558, 2, 5);
  }
  function thread() {
    const view = state.view!;
    heading();
    const full = readingText(view);
    font(31, true);
    let large = full.length < 300 ? wrapLines(full, 552, measure) : [];
    const lead = full.match(/^(.+?[.!?])\s+(.+)$/s);
    if (large.length && lead && measure(lead[1]!) <= 552) {
      const split = [lead[1]!, ...wrapLines(lead[2]!, 552, measure)];
      if (split.length <= 6) large = split;
    }
    if (large.length && large.length <= 6) {
      large.forEach((str, i) => text(str, 12, 64 + i * 36, 31, 552, i ? 14 : 15, i === 0));
    } else {
      const read = readingWindow(full, offset);
      frame.body = read.text;
      frame.last = read.last;
      frame.line = read.line;
    }
    const y = 288 - BOTTOM;
    rect(9, y - 2, 558, 2, 5);
    if ((state.snapshot.canVoice || state.voice?.footer) && !view.question) {
      rect(15, y + 5, 7, 11, 14, 3);
      c.beginPath();
      c.arc(18.5, y + 12, 6.6, 0, Math.PI);
      c.strokeStyle = shade(14);
      c.lineWidth = 2;
      c.stroke();
      line(18, y + 19, 18, y + 22);
      line(15, y + 22, 22, y + 22);
    } else status(view.question ? "question" : "done", 18, y + 14, 0.65);
    frame.footer = threadFooter(state);
    [4, 8, 12, 6, 15, 9, 5, 10, 6, 4].forEach((h, i) => rect(259 + i * 6, y + 14 - h / 2, 3, h, 11, 1));
  }
  function choices() {
    const q = currentQuestion(state);
    if (!q || !q.options.length || !state.view) return false;
    const items = q.options.slice(0, 20).map((o) => o.label);
    if (items.length < 20) items.push("Back to list");
    font(26, true);
    const lines = wrapLines(q.question, 548, measure);
    if (lines.length > 4) return false;
    font(20, true);
    const pair = Math.floor(selected / 2) * 2;
    const labels = items.slice(pair, pair + 2);
    if (labels.some((name) => measure(name) > 249)) return false;
    heading();
    lines.forEach((str, i) => text(str, 14, 73 + i * 32, 26, 548, 15, true));
    labels.forEach((str, i) => {
      const x = 12 + 282 * i,
        focus = pair + i === selected;
      rect(x, 190, 270, 52, focus ? 15 : 10, 10, focus ? 0 : 2);
      font(20, true);
      text(str, x + (270 - measure(str)) / 2, 223, 20, 250, focus ? 0 : 14, true);
    });
    text("Swipe to select", 14, 280, 17, 160, 13, true);
    text(selected + 1 + " / " + items.length, 268, 280, 16, 84, 11);
    text("Tap to confirm", 562, 280, 17, 180, 13, true, true);
    return true;
  }
  rect(0, 0, 576, 288, 0);
  if (menu) inbox(menu);
  else if (reader) thread();
  else if (!(state.screen.kind === "question" && !state.screen.submission && choices())) {
    // Keep long questions, recording, queue and error controls as native text.
    frame.header = page.texts[0]?.content || " ";
    frame.body = page.texts[1]?.content || " ";
    return frame;
  }
  const tile = createCanvas(288, 144),
    dest = tile.getContext("2d")!;
  for (const { xPosition, yPosition } of tiles) {
    dest.drawImage(surface, xPosition, yPosition, 288, 144, 0, 0, 288, 144);
    frame.images.push(tile.toDataURL("image/png").split(",")[1]!);
  }
  if (reader && (state.snapshot.canVoice || state.voice?.footer)) readers.set(reader, frame);
  return frame;
}

// The whole moving list shares one firmware text surface, including the focus
// outline. An image per row would serialize over BLE even for a one-step swipe.
function columns(left: string, right: string, width: number) {
  const tail = pxTruncate(right.replace(/[\r\n]/g, " "), width / 2);
  const space = width - getTextWidth(tail);
  const label = pxTruncate(left, space - 10);
  return label + " ".repeat(Math.max(0, Math.floor((space - getTextWidth(label)) / getTextWidth(" ")))) + tail;
}

function inboxModel(state: AppState, rows: ReturnType<typeof menuRows>, selected: number) {
  const entries = state.history?.entries ?? state.snapshot.entries;
  const count = entries.filter((e) => e.attention === "question" || e.attention === "approval").length;
  const heading = state.questionsOnly ? "Questions" : state.history ? "All sessions" : "Inbox";
  const note =
    state.notice ??
    (state.snapshot.error
      ? "Offline"
      : count
        ? count + " waiting"
        : entries.length + (entries.length === 1 ? " chat" : " chats"));
  const first = Math.max(0, Math.min(selected - 1, rows.length - 3));
  const items = rows.slice(first, first + 3).map((row, offset) => {
    const e = row.kind === "open" ? entries.find((e) => e.threadId === row.threadId) : undefined;
    const label = e
      ? title(e)
      : row.kind === "inbox"
        ? "Back to inbox"
        : row.label.startsWith("Older")
          ? "Older sessions"
          : row.label.includes("Newer")
            ? "Newer sessions"
            : "All sessions";
    return { entry: e, label, index: first + offset, focus: first + offset === selected };
  });
  return { heading, note, items, total: rows.length };
}

function inboxFrame({ heading, note, items, total }: ReturnType<typeof inboxModel>): Frame {
  const lines: string[] = [];
  for (const { entry: e, label, focus, index } of items) {
    const age = e ? ago(e.updatedAt) : "";
    const device = e ? pxTruncate(machine(e).replace(/\s+/g, " "), 115) : "";
    if (lines.length) lines.push("");
    if (focus) {
      const info = e
        ? [GLYPH[e.attention] + "  " + labels[e.attention], device].filter(Boolean).join("     /     ")
        : "Tap to open";
      lines.push(
        "┏" + "━".repeat(25) + "┓",
        "┃   " + columns("▶  " + label, age, 470) + "   ┃",
        "┃   " + columns(info, index + 1 + " / " + total, 470) + "   ┃",
        "┗" + "━".repeat(25) + "┛",
      );
    } else {
      lines.push(
        "    " +
          columns(
            (e ? GLYPH[e.attention] : "◇") + "    " + label,
            device ? columns(device, age, Math.max(124, getTextWidth(device) + 85)) : age,
            494,
          ),
      );
    }
  }
  return { images: [], header: columns("  ▍  " + heading, note, 536), body: lines.join("\n"), line: 0, last: 0 };
}
