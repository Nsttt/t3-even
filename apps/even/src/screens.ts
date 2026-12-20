import type { Answers, InboxSnapshot, ProjectEntry, Question, ThreadEntry, ThreadView } from "@t3-even/shared/model";
import { clip, GLYPH, inboxLabel, LIST_ITEM_MAX, paginate, plainText } from "@t3-even/shared/text";

/** What a transcribed voice recording is for. */
export type VoiceTarget =
  | { readonly kind: "prompt"; readonly threadId: string; readonly title: string }
  | { readonly kind: "launch"; readonly projectId: string; readonly title: string }
  | {
      readonly kind: "answer";
      readonly threadId: string;
      readonly index: number;
      readonly answers: Answers;
    };

export type Screen =
  | { readonly kind: "inbox" }
  | { readonly kind: "projects" }
  | { readonly kind: "project"; readonly projectId: string; readonly title: string }
  | { readonly kind: "thread"; readonly threadId: string; readonly page: number; readonly back?: Screen }
  | {
      readonly kind: "question";
      readonly threadId: string;
      readonly index: number;
      readonly answers: Answers;
      readonly back?: Screen;
    }
  | {
      readonly kind: "voice";
      readonly phase: "listening" | "transcribing" | "failed";
      readonly target: VoiceTarget;
      readonly back: Screen;
      readonly message?: string;
    }
  | { readonly kind: "confirm"; readonly target: VoiceTarget; readonly back: Screen; readonly text: string };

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
  /** Loaded when the project list opens; null while loading. */
  readonly projects?: ReadonlyArray<ProjectEntry> | null;
  /** Threads of the open project; null while loading. */
  readonly browse?: { readonly projectId: string; readonly entries: ReadonlyArray<ThreadEntry> } | null;
}

const HEADER_HEIGHT = 36;
const BODY_Y = 40;
const BODY_HEIGHT = 288 - BODY_Y;
// The firmware font fits nine lines of about 60 characters under the header; leave a margin.
const LINE_CHARS = 56;
const PAGE_LINES = 8;
// One list row is kept for navigation, so a G2 list of 20 shows 19 threads.
export const LIST_ROWS = 19;
export const PROJECTS_ITEM = "> Projects and new threads";
export const NEW_THREAD_ITEM = "+ New thread by voice";
export const CONFIRM_ITEMS = ["Send", "Speak again", "Cancel"] as const;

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

const list = (name: string, items: ReadonlyArray<string>): ListBox => ({
  id: 2,
  name,
  y: BODY_Y,
  height: BODY_HEIGHT,
  items: items.map((item) => clip(item, LIST_ITEM_MAX)),
});

export function canSpeak(state: AppState): boolean {
  return state.snapshot.voice === true;
}

export function threadPages(view: ThreadView, voice = false): string[] {
  const parts: string[] = [];
  if (view.entry.attention === "approval") parts.push(`${GLYPH.approval} Waiting for approval. Approve it in T3.`);
  if (view.question) parts.push(`${GLYPH.question} The agent asked a question. Tap to answer.`);
  else if (voice) parts.push("Tap to reply by voice.");
  if (view.entry.attention === "running") parts.push(`${GLYPH.running} Still working...`);
  if (view.prompt) parts.push(`> ${clip(plainText(view.prompt).replace(/\s+/g, " "), 120)}`);
  parts.push(view.reply ? plainText(view.reply) : "No reply yet.");
  return paginate(parts.join("\n\n"), LINE_CHARS, PAGE_LINES);
}

export function currentQuestion(state: AppState): Question | null {
  if (state.screen.kind !== "question") return null;
  return state.view?.question?.questions[state.screen.index] ?? null;
}

/** Inbox rows on the glasses: the most urgent threads, then the way into projects. */
export function inboxRows(state: AppState): ReadonlyArray<ThreadEntry> {
  return state.snapshot.entries.slice(0, LIST_ROWS);
}

/** Project rows: an optional new-thread row first, then recent threads. */
export function projectRows(state: AppState): ReadonlyArray<ThreadEntry | "new"> {
  const entries = state.browse?.entries.slice(0, LIST_ROWS) ?? [];
  return canSpeak(state) ? ["new", ...entries] : entries;
}

function knownEntry(state: AppState, threadId: string): ThreadEntry | undefined {
  return (
    state.snapshot.entries.find((entry) => entry.threadId === threadId) ??
    state.browse?.entries.find((entry) => entry.threadId === threadId)
  );
}

function projectLabel(project: ProjectEntry): string {
  return project.machine ? `${clip(project.title, 40)} · ${clip(project.machine, 18)}` : project.title;
}

function voiceContext(target: VoiceTarget, state: AppState): string {
  if (target.kind === "prompt") return `Reply to: ${clip(target.title, 100)}`;
  if (target.kind === "launch") return `New thread in ${clip(target.title, 80)}`;
  const question = state.view?.question?.questions[target.index];
  return question ? clip(question.question, 160) : "Answer the question";
}

export function buildPage(state: AppState): Page {
  const { screen, snapshot, view } = state;
  switch (screen.kind) {
    case "inbox": {
      const entries = snapshot.entries;
      const needYou = entries.filter(
        (entry) => entry.attention === "question" || entry.attention === "approval",
      ).length;
      const status = snapshot.error
        ? "offline"
        : (state.notice ??
          (needYou > 0
            ? `${needYou} need${needYou === 1 ? "s" : ""} you`
            : entries.length
              ? `${entries.length} active`
              : "all clear"));
      const title = clip(`T3 · ${status}`, LIST_ITEM_MAX);
      return {
        texts: [header(title)],
        list: list("inbox", [...inboxRows(state).map(inboxLabel), PROJECTS_ITEM]),
      };
    }
    case "projects": {
      const title = clip(`T3 · ${state.notice ?? "Projects"}`, LIST_ITEM_MAX);
      if (!state.projects) return { texts: [header(title), body("Loading...")], list: null };
      if (state.projects.length === 0) return { texts: [header(title), body("No projects.")], list: null };
      return { texts: [header(title)], list: list("projects", state.projects.slice(0, 20).map(projectLabel)) };
    }
    case "project": {
      const title = clip(`${state.notice ?? screen.title}`, LIST_ITEM_MAX);
      if (state.browse?.projectId !== screen.projectId) {
        return { texts: [header(title), body("Loading...")], list: null };
      }
      const rows = projectRows(state);
      if (rows.length === 0) return { texts: [header(title), body("No threads yet.")], list: null };
      return {
        texts: [header(title)],
        list: list(
          "threads",
          rows.map((row) => (row === "new" ? NEW_THREAD_ITEM : inboxLabel({ ...row, projectTitle: "" }))),
        ),
      };
    }
    case "voice": {
      const heading =
        screen.phase === "listening" ? `${GLYPH.done} Listening` : screen.phase === "failed" ? "Voice" : "Transcribing";
      const hint =
        screen.phase === "listening"
          ? "Speak now.\n\nTap when you are done. Double tap to cancel."
          : screen.phase === "failed"
            ? `${screen.message ?? "Something went wrong."}\n\nTap to try again. Double tap to go back.`
            : "Turning your words into text...";
      return { texts: [header(heading), body(`${voiceContext(screen.target, state)}\n\n${hint}`)], list: null };
    }
    case "confirm": {
      const heading =
        screen.target.kind === "launch"
          ? clip(`New thread in ${screen.target.title}?`, LIST_ITEM_MAX)
          : screen.target.kind === "answer"
            ? "Answer with this?"
            : "Send this?";
      return {
        texts: [header(heading), { ...body(`"${clip(screen.text, 200)}"`), height: 96, capture: false }],
        list: { id: 3, name: "confirm", y: 140, height: 148, items: [...CONFIRM_ITEMS] },
      };
    }
  }

  if (view?.entry.threadId !== screen.threadId) {
    const entry = knownEntry(state, screen.threadId);
    const title = entry ? `${GLYPH[entry.attention]} ${clip(entry.title, LIST_ITEM_MAX - 2)}` : "T3";
    return { texts: [header(title), body("Loading...")], list: null };
  }
  if (screen.kind === "thread") {
    const pages = threadPages(view, canSpeak(state));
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
    const how = canSpeak(state) ? "Tap to answer by voice." : "This needs a typed answer. Answer it in T3.";
    return { texts: [header(title), body(`${clip(question.question, 300)}\n\n${how}`)], list: null };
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
