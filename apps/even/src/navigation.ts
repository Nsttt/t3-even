import type { Answers, ThreadView, InboxSnapshot } from "@t3-even/shared/model";
import { currentQuestion, menuRows, threadPages, type AnswerStatus, type AppState } from "./screens.ts";

export type Input =
  | { readonly type: "click"; readonly listIndex?: number }
  | { readonly type: "double" }
  | { readonly type: "next" }
  | { readonly type: "prev" };

export type Effect =
  | { readonly kind: "open"; readonly threadId: string; readonly answerOnOpen?: true }
  | { readonly kind: "answer"; readonly threadId: string; readonly requestId: string; readonly answers: Answers }
  | { readonly kind: "browse"; readonly cursor: number; readonly previous: readonly number[] }
  | { readonly kind: "record" }
  | { readonly kind: "exit" };

export function launchDestination(snapshot: InboxSnapshot) {
  const target = snapshot.launch;
  if (!target || snapshot.error) return;
  const entry = snapshot.entries.find((e) => e.threadId === target.threadId);
  if (!entry) return;
  if (target.requestId) {
    if (entry.attention !== "question") return;
    if (snapshot.entries.filter((e) => e.attention === "question").length > 1) return { kind: "questions" } as const;
  } else if (entry.attention !== "approval" && entry.attention !== "failed" && entry.attention !== "done") return;
  return { kind: "thread", threadId: target.threadId, requestId: target.requestId } as const;
}

export function navigate(state: AppState, input: Input): { state: AppState; effect: Effect | null } {
  const { screen, view } = state;
  const stay = { state, effect: null };

  const back = { state: { ...state, screen: { kind: "inbox" as const }, view: null, notice: null }, effect: null };
  if (screen.kind === "inbox") {
    if (state.browsing) return stay;
    if (input.type === "double")
      return state.history || state.questionsOnly
        ? { state: { ...state, history: undefined, questionsOnly: false, notice: null }, effect: null }
        : { state, effect: { kind: "exit" } };
    if (input.type !== "click") return stay;
    const row = menuRows(state)[input.listIndex ?? 0];
    if (!row) return stay;
    if (row.kind === "inbox")
      return { state: { ...state, history: undefined, questionsOnly: false, notice: null }, effect: null };
    if (row.kind === "browse")
      return {
        state: { ...state, browsing: true, notice: null },
        effect: { kind: "browse", cursor: row.cursor, previous: row.previous },
      };
    return {
      state: { ...state, notice: null, view: null, screen: { kind: "thread", threadId: row.threadId, page: 0 } },
      effect: { kind: "open", threadId: row.threadId, ...(state.questionsOnly ? { answerOnOpen: true } : {}) },
    };
  }

  if (screen.kind === "question" && screen.submission) {
    if (screen.submission === "sending") return stay;
    const tap = input.type === "click" && input.listIndex === undefined;
    if (tap && screen.submission !== "sent") return back;
    if (!tap && input.type !== "double") return stay;
    // Keep the conversation visible during refresh, without reoffering the answered question.
    const cached: ThreadView | null =
      screen.submission === "sent" && view
        ? { ...view, question: null, entry: { ...view.entry, attention: "running", status: "running" } }
        : null;
    return {
      state: { ...state, screen: { kind: "thread", threadId: screen.threadId, page: 0 }, view: cached },
      effect: { kind: "open", threadId: screen.threadId },
    };
  }

  if (input.type === "double") {
    if (screen.kind === "question") {
      return { state: { ...state, screen: { kind: "thread", threadId: screen.threadId, page: 0 } }, effect: null };
    }
    return { state: { ...state, screen: { kind: "inbox" }, view: null }, effect: null };
  }

  if (screen.kind === "thread") {
    if (!view) return stay;
    if (input.type === "click" && !view.question)
      return state.snapshot.canVoice ? { state, effect: { kind: "record" } } : back;
    const last = threadPages(view).length - 1;
    const page = Math.min(screen.page, last);
    if (input.type === "prev")
      return { state: { ...state, screen: { ...screen, page: Math.max(0, page - 1) } }, effect: null };
    if (input.type === "click" && view.question) {
      return {
        state: { ...state, screen: { kind: "question", threadId: screen.threadId, index: 0, answers: {} } },
        effect: null,
      };
    }
    return { state: { ...state, screen: { ...screen, page: Math.min(last, page + 1) } }, effect: null };
  }

  const question = currentQuestion(state);
  const request = view?.question;
  if (input.type !== "click") return stay;
  if (!question || !request || !question.options.length || input.listIndex === question.options.length) return back;
  const option = question.options[input.listIndex ?? 0];
  if (!option) return stay;
  // The glasses pick one option at a time; multi-select questions still get an array.
  const answers = { ...screen.answers, [question.id]: question.multiSelect ? [option.value] : option.value };
  if (screen.index + 1 < request.questions.length) {
    return { state: { ...state, screen: { ...screen, index: screen.index + 1, answers } }, effect: null };
  }
  return {
    state: { ...state, screen: { ...screen, answers, submission: "sending" } },
    effect: { kind: "answer", threadId: screen.threadId, requestId: request.requestId, answers },
  };
}

export function finishAnswer(state: AppState, threadId: string, requestId: string, status: number): AppState {
  const { screen, view } = state;
  if (
    screen.kind !== "question" ||
    screen.submission !== "sending" ||
    screen.threadId !== threadId ||
    view?.question?.requestId !== requestId
  )
    return state;
  const submission: AnswerStatus =
    status === 200 ? "sent" : status === 403 ? "denied" : status === 409 || status === 404 ? "expired" : "unknown";
  return { ...state, screen: { ...screen, submission } };
}
