import type { Answers } from "@t3-even/shared/model";
import { currentQuestion, threadPages, type AppState } from "./screens.ts";

export type Input =
  | { readonly type: "click"; readonly listIndex?: number }
  | { readonly type: "double" }
  | { readonly type: "next" }
  | { readonly type: "prev" };

export type Effect =
  | { readonly kind: "open"; readonly threadId: string }
  | { readonly kind: "answer"; readonly threadId: string; readonly requestId: string; readonly answers: Answers }
  | { readonly kind: "exit" };

export function navigate(state: AppState, input: Input): { state: AppState; effect: Effect | null } {
  const { screen, view } = state;
  const stay = { state, effect: null };

  if (screen.kind === "inbox") {
    if (input.type === "double") return { state, effect: { kind: "exit" } };
    if (input.type !== "click") return stay;
    const entry = state.snapshot.entries[input.listIndex ?? 0];
    if (!entry) return stay;
    return {
      state: { ...state, notice: null, view: null, screen: { kind: "thread", threadId: entry.threadId, page: 0 } },
      effect: { kind: "open", threadId: entry.threadId },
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
  if (input.type !== "click" || !question || !request) return stay;
  const option = question.options[input.listIndex ?? 0];
  if (!option) return stay;
  // The glasses pick one option at a time; multi-select questions still get an array.
  const answers = { ...screen.answers, [question.id]: question.multiSelect ? [option.value] : option.value };
  if (screen.index + 1 < request.questions.length) {
    return { state: { ...state, screen: { ...screen, index: screen.index + 1, answers } }, effect: null };
  }
  return {
    state: { ...state, screen: { kind: "inbox" }, view: null, notice: "answer sent" },
    effect: { kind: "answer", threadId: screen.threadId, requestId: request.requestId, answers },
  };
}
