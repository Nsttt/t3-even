import type { VoicePage } from "./voice.ts";
import type { Answers, InboxSnapshot, Question, SessionPage, ThreadView } from "@t3-even/shared/model";
import { clip, GLYPH, inboxLabel, LIST_ITEM_MAX, paginate, plainText } from "@t3-even/shared/text";

export type AnswerStatus = "sending" | "sent" | "denied" | "expired" | "unknown";

export type Screen =
  | { readonly kind: "inbox" }
  | { readonly kind: "thread"; readonly threadId: string; readonly page: number }
  | {
      readonly kind: "question";
      readonly threadId: string;
      readonly index: number;
      readonly answers: Answers;
      readonly submission?: AnswerStatus;
    };

export interface TextBox {
  readonly id: number;
  readonly name: string;
  readonly y: number;
  readonly height: number;
  readonly content: string;
  readonly capture: boolean;
}

export interface ListBox {
  readonly id: number;
  readonly name: string;
  readonly y: number;
  readonly height: number;
  readonly items: ReadonlyArray<string>;
}

/** One glasses page; at most one container captures input, and a list always does. */
export interface Page {
  readonly texts: ReadonlyArray<TextBox>;
  readonly list: ListBox | null;
}

export interface AppState {
  readonly voice?: VoicePage;
  readonly snapshot: InboxSnapshot;
  readonly screen: Screen;
  readonly view: ThreadView | null;
  readonly notice: string | null;
  readonly history?: SessionPage & { cursor: number; previous: readonly number[] };
  readonly browsing?: boolean;
  readonly questionsOnly?: boolean;
  readonly needsPairing?: boolean;
}

const HEADER_HEIGHT = 36;
const BODY_Y = 40;
const BODY_HEIGHT = 288 - BODY_Y;
// The firmware font fits nine lines of about 60 characters under the header; leave a margin.
const LINE_CHARS = 56;
const PAGE_LINES = 8;

const header = (content: string): TextBox => ({
  id: 1,
  name: "header",
  y: 0,
  height: HEADER_HEIGHT,
  content,
  capture: false,
});

const body = (content: string): TextBox => ({
  id: 2,
  name: "body",
  y: BODY_Y,
  height: BODY_HEIGHT,
  content,
  capture: true,
});

export function threadPages(view: ThreadView): string[] {
  const parts: string[] = [];
  if (view.entry.attention === "approval") parts.push(`${GLYPH.approval} Waiting for approval. Approve it in T3.`);
  if (view.question) parts.push(`${GLYPH.question} The agent asked a question. Tap to answer.`);
  if (view.entry.attention === "running") parts.push(`${GLYPH.running} Still working...`);
  if (view.prompt) parts.push(`> ${clip(plainText(view.prompt).replace(/\s+/g, " "), 120)}`);
  parts.push(view.reply ? plainText(view.reply) : "No reply yet.");
  return paginate(parts.join("\n\n"), LINE_CHARS, PAGE_LINES);
}

export function currentQuestion(state: AppState): Question | null {
  if (state.screen.kind !== "question") return null;
  return state.view?.question?.questions[state.screen.index] ?? null;
}

export type MenuRow =
  | { label: string; kind: "open"; threadId: string }
  | { label: string; kind: "browse"; cursor: number; previous: readonly number[] }
  | { label: string; kind: "inbox" };

export function menuRows({ snapshot, history, questionsOnly }: AppState): MenuRow[] {
  const rows: MenuRow[] = [];
  if (history) {
    rows.push({ label: "< Inbox", kind: "inbox" });
    const last = history.previous.at(-1);
    if (last !== undefined)
      rows.push({ label: "< Newer", kind: "browse", cursor: last, previous: history.previous.slice(0, -1) });
    for (const entry of history.entries)
      rows.push({
        kind: "open",
        threadId: entry.threadId,
        label: clip(entry.title.replace(/\s+/g, " ").trim() || "Untitled", 42) + "  " + entry.updatedAt.slice(0, 10),
      });
    if (history.nextCursor !== null)
      rows.push({
        label: "Older >",
        kind: "browse",
        cursor: history.nextCursor,
        previous: [...history.previous, history.cursor],
      });
  } else if (questionsOnly) {
    for (const entry of snapshot.entries.filter((e) => e.attention === "question").slice(0, 20))
      rows.push({ label: inboxLabel(entry), kind: "open", threadId: entry.threadId });
    if (rows.length < 20) rows.push({ label: "< Inbox", kind: "inbox" });
  } else {
    for (const entry of snapshot.entries.slice(0, snapshot.canBrowse ? 19 : 20))
      rows.push({ label: inboxLabel(entry), kind: "open", threadId: entry.threadId });
    if (snapshot.canBrowse) rows.push({ label: "All sessions >", kind: "browse", cursor: 0, previous: [] });
  }
  return rows;
}

export function buildPage(state: AppState): Page {
  if (state.needsPairing) {
    return { texts: [header("T3 · Pairing"), body("Open T3 Code in the Even app on your phone to pair.")], list: null };
  }
  const { screen, snapshot, view } = state;
  if (screen.kind !== "inbox" && view?.entry.threadId !== screen.threadId) {
    const entry = (state.history ?? snapshot).entries.find((candidate) => candidate.threadId === screen.threadId);
    const title = entry ? `${GLYPH[entry.attention]} ${clip(entry.title, LIST_ITEM_MAX - 2)}` : "T3";
    return { texts: [header(title), body("Loading...")], list: null };
  }
  if (screen.kind === "inbox" || !view) {
    const rows = menuRows(state);
    if (state.browsing || (snapshot.error === "connecting" && !rows.length)) {
      return {
        texts: [header("T3 · Connecting"), body(state.browsing ? "Loading sessions..." : "Loading inbox...")],
        list: null,
      };
    }
    const label = state.questionsOnly
      ? "Questions · " + rows.filter((row) => row.kind === "open").length
      : state.history
        ? "All sessions · " + (state.history.previous.length + 1)
        : "Inbox · " + snapshot.entries.length;
    const status = state.notice ?? (snapshot.error ? "Offline · retrying" : label + "   Swipe + tap");
    if (!rows.length)
      return {
        texts: [
          header(status),
          body(snapshot.error ? "Check Tailscale and the bridge." : "All clear. Nothing needs you."),
        ],
        list: null,
      };
    return {
      texts: [header(clip(status, LIST_ITEM_MAX))],
      list: {
        id: state.history ? 5 : 4,
        name: state.history ? "sessions" : "inbox",
        y: BODY_Y,
        height: BODY_HEIGHT,
        items: rows.map((row) => row.label),
      },
    };
  }
  if (screen.kind === "thread") {
    if (state.voice?.body !== undefined)
      return { texts: [header(state.voice.title), body(state.voice.body)], list: null };
    const pages = threadPages(view);
    const page = Math.min(screen.page, pages.length - 1);
    const position = pages.length > 1 ? `  ${page + 1}/${pages.length}` : "";
    const hint = view.question ? "Tap: answer" : snapshot.canVoice ? "Tap: rec  2x: back" : "Tap: list";
    const title = `${GLYPH[view.entry.attention]} ${clip(view.entry.title, 43 - hint.length - position.length)}${position}  ${hint}`;
    return { texts: [header(state.voice?.title ?? title), body(pages[page] ?? "")], list: null };
  }
  if (screen.submission) {
    const messages: Record<AnswerStatus, string> = {
      sending: "Sending answer...",
      sent: "Answer sent.",
      denied: "Answer not sent. This thread needs higher access. Answer in T3.",
      expired: "This question is no longer pending. Check the thread in T3.",
      unknown: "Answer not confirmed. Check T3 before trying again.",
    };
    const hint =
      screen.submission === "sending"
        ? ""
        : screen.submission === "sent"
          ? "\n\nTap to return to the chat."
          : "\n\nTap to return to the list.";
    return { texts: [header(clip(view.entry.title, 40)), body(messages[screen.submission] + hint)], list: null };
  }
  const question = currentQuestion(state);
  const count = view.question?.questions.length ?? 0;
  if (!question)
    return { texts: [header(`${GLYPH.question} Question`), body("This question was answered.")], list: null };
  const title = `${GLYPH.question} ${clip(question.header, 40)}${count > 1 ? `  ${screen.index + 1}/${count}` : ""}`;
  if (question.options.length === 0) {
    return {
      texts: [header(title), body(`${clip(question.question, 300)}\n\nThis needs a typed answer. Answer it in T3.`)],
      list: null,
    };
  }
  return {
    texts: [header(title), { ...body(clip(question.question, 160)), height: 96, capture: false }],
    list: {
      id: 3,
      name: "options",
      y: 140,
      height: 148,
      items: [
        ...question.options.slice(0, 20).map((option) => clip(option.label, LIST_ITEM_MAX)),
        ...(question.options.length < 20 ? ["< Back to list"] : []),
      ],
    },
  };
}

// Keep the exact startup geometry so the G2 can navigate without a page rebuild.
export function textMenuPage(page: Page, selected: number): Page {
  if (!page.list) return page;
  const { items } = page.list;
  const prompt = page.texts[1]?.content;
  const count = prompt ? 3 : 5;
  const start = Math.floor(selected / count) * count;
  const lines = items
    .slice(start, start + count)
    .map((label, index) => (index + start === selected ? "> " : "  ") + clip(label.replace(/\s+/g, " "), 43));
  if (prompt) lines.unshift(clip(prompt.replace(/\s+/g, " "), 108), "");
  const heading = clip(page.texts[0]?.content ?? "T3", 35);
  return { texts: [header(`${heading}   ${selected + 1}/${items.length}`), body(lines.join("\n"))], list: null };
}

export type PageChange =
  | { readonly kind: "none" }
  | { readonly kind: "rebuild" }
  | { readonly kind: "update"; readonly texts: ReadonlyArray<TextBox> };

/** Text-only changes update in place, which is flicker-free on the glasses; anything else rebuilds. */
export function diffPage(previous: Page | null, next: Page): PageChange {
  if (!previous) return { kind: "rebuild" };
  const shape = (page: Page) =>
    JSON.stringify({
      texts: page.texts.map(({ content: _, ...rest }) => rest),
      list: page.list,
    });
  if (shape(previous) !== shape(next)) return { kind: "rebuild" };
  const changed = next.texts.filter((text, index) => previous.texts[index]?.content !== text.content);
  return changed.length === 0 ? { kind: "none" } : { kind: "update", texts: changed };
}
