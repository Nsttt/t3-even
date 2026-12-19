import type { Answers, InboxSnapshot, Question, ThreadView } from "@t3-even/shared/model";
import { clip, GLYPH, inboxLabel, LIST_ITEM_MAX, paginate, plainText } from "@t3-even/shared/text";

export type Screen =
  | { readonly kind: "inbox" }
  | { readonly kind: "thread"; readonly threadId: string; readonly page: number }
  | { readonly kind: "question"; readonly threadId: string; readonly index: number; readonly answers: Answers };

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
  readonly snapshot: InboxSnapshot;
  readonly screen: Screen;
  readonly view: ThreadView | null;
  readonly notice: string | null;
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

export function buildPage(state: AppState): Page {
  const { screen, snapshot, view } = state;
  if (screen.kind !== "inbox" && view?.entry.threadId !== screen.threadId) {
    const entry = snapshot.entries.find((candidate) => candidate.threadId === screen.threadId);
    const title = entry ? `${GLYPH[entry.attention]} ${clip(entry.title, LIST_ITEM_MAX - 2)}` : "T3";
    return { texts: [header(title), body("Loading...")], list: null };
  }
  if (screen.kind === "inbox" || !view) {
    const entries = snapshot.entries;
    const needYou = entries.filter((entry) => entry.attention === "question" || entry.attention === "approval").length;
    const status = snapshot.error
      ? "offline"
      : (state.notice ?? (needYou > 0 ? `${needYou} need${needYou === 1 ? "s" : ""} you` : `${entries.length} active`));
    const title = clip(`T3 · ${status}`, LIST_ITEM_MAX);
    if (entries.length === 0) return { texts: [header(title), body("All clear. Nothing needs you.")], list: null };
    return {
      texts: [header(title)],
      list: { id: 2, name: "inbox", y: BODY_Y, height: BODY_HEIGHT, items: entries.map(inboxLabel) },
    };
  }
  if (screen.kind === "thread") {
    const pages = threadPages(view);
    const page = Math.min(screen.page, pages.length - 1);
    const position = pages.length > 1 ? `  ${page + 1}/${pages.length}` : "";
    const title = `${GLYPH[view.entry.attention]} ${clip(view.entry.title, LIST_ITEM_MAX - 4 - position.length)}${position}`;
    return { texts: [header(title), body(pages[page] ?? "")], list: null };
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
      items: question.options.slice(0, 20).map((option) => clip(option.label, LIST_ITEM_MAX)),
    },
  };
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
