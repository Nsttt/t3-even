import type { Answers } from "@t3-even/shared/model";
import {
  canSpeak,
  currentQuestion,
  inboxRows,
  projectRows,
  threadPages,
  type AppState,
  type Screen,
  type VoiceTarget,
} from "./screens.ts";

export type Input =
  | { readonly type: "click"; readonly listIndex?: number }
  | { readonly type: "double" }
  | { readonly type: "next" }
  | { readonly type: "prev" };

export type Effect =
  | { readonly kind: "open"; readonly threadId: string }
  | { readonly kind: "answer"; readonly threadId: string; readonly requestId: string; readonly answers: Answers }
  | { readonly kind: "projects" }
  | { readonly kind: "threads"; readonly projectId: string }
  | { readonly kind: "listen" }
  | { readonly kind: "transcribe" }
  | { readonly kind: "stopListening" }
  | { readonly kind: "prompt"; readonly threadId: string; readonly message: string }
  | { readonly kind: "launch"; readonly projectId: string; readonly message: string }
  | { readonly kind: "exit" };

type Result = { state: AppState; effect: Effect | null };

const listen = (state: AppState, target: VoiceTarget, back: Screen): Result => ({
  state: { ...state, notice: null, screen: { kind: "voice", phase: "listening", target, back } },
  effect: { kind: "listen" },
});

/** Where double tap goes from each screen. */
function back(state: AppState): Result {
  const { screen } = state;
  const to = (next: Screen, effect: Effect | null = null): Result => ({
    state: { ...state, notice: null, screen: next },
    effect,
  });
  switch (screen.kind) {
    case "inbox":
      return { state, effect: { kind: "exit" } };
    case "projects":
      return to({ kind: "inbox" });
    case "project":
      return to({ kind: "projects" });
    case "thread":
      return { state: { ...state, view: null, screen: screen.back ?? { kind: "inbox" } }, effect: null };
    case "question":
      return to({ kind: "thread", threadId: screen.threadId, page: 0, ...(screen.back ? { back: screen.back } : {}) });
    case "voice":
      // Stopping the microphone is harmless when it already stopped.
      return to(screen.back, { kind: "stopListening" });
    case "confirm":
      return to(screen.back);
  }
}

export function navigate(state: AppState, input: Input): Result {
  const { screen, view } = state;
  const stay = { state, effect: null };
  if (input.type === "double") return back(state);

  switch (screen.kind) {
    case "inbox": {
      if (input.type !== "click") return stay;
      const rows = inboxRows(state);
      const index = input.listIndex ?? 0;
      if (index === rows.length) {
        return {
          state: { ...state, notice: null, projects: null, screen: { kind: "projects" } },
          effect: { kind: "projects" },
        };
      }
      const entry = rows[index];
      if (!entry) return stay;
      return {
        state: { ...state, notice: null, view: null, screen: { kind: "thread", threadId: entry.threadId, page: 0 } },
        effect: { kind: "open", threadId: entry.threadId },
      };
    }
    case "projects": {
      const project = input.type === "click" ? state.projects?.[input.listIndex ?? 0] : undefined;
      if (!project) return stay;
      return {
        state: {
          ...state,
          notice: null,
          browse: null,
          screen: { kind: "project", projectId: project.projectId, title: project.title },
        },
        effect: { kind: "threads", projectId: project.projectId },
      };
    }
    case "project": {
      if (input.type !== "click" || state.browse?.projectId !== screen.projectId) return stay;
      const row = projectRows(state)[input.listIndex ?? 0];
      if (!row) return stay;
      if (row === "new")
        return listen(state, { kind: "launch", projectId: screen.projectId, title: screen.title }, screen);
      return {
        state: {
          ...state,
          notice: null,
          view: null,
          screen: { kind: "thread", threadId: row.threadId, page: 0, back: screen },
        },
        effect: { kind: "open", threadId: row.threadId },
      };
    }
    case "thread": {
      if (!view || view.entry.threadId !== screen.threadId) return stay;
      const last = threadPages(view, canSpeak(state)).length - 1;
      const page = Math.min(screen.page, last);
      if (input.type === "prev")
        return { state: { ...state, screen: { ...screen, page: Math.max(0, page - 1) } }, effect: null };
      if (input.type === "click" && view.question) {
        return {
          state: {
            ...state,
            screen: {
              kind: "question",
              threadId: screen.threadId,
              index: 0,
              answers: {},
              ...(screen.back ? { back: screen.back } : {}),
            },
          },
          effect: null,
        };
      }
      if (input.type === "click" && canSpeak(state)) {
        return listen(state, { kind: "prompt", threadId: screen.threadId, title: view.entry.title }, screen);
      }
      return { state: { ...state, screen: { ...screen, page: Math.min(last, page + 1) } }, effect: null };
    }
    case "voice": {
      if (input.type !== "click") return stay;
      if (screen.phase === "listening") {
        return { state: { ...state, screen: { ...screen, phase: "transcribing" } }, effect: { kind: "transcribe" } };
      }
      if (screen.phase === "failed") return listen(state, screen.target, screen.back);
      return stay;
    }
    case "confirm":
      return confirm(state, screen, input);
    case "question":
      break;
  }

  const question = currentQuestion(state);
  const request = view?.question;
  if (input.type !== "click" || !question || !request || screen.kind !== "question") return stay;
  if (question.options.length === 0) {
    if (!canSpeak(state)) return stay;
    return listen(
      state,
      { kind: "answer", threadId: screen.threadId, index: screen.index, answers: screen.answers },
      screen,
    );
  }
  const option = question.options[input.listIndex ?? 0];
  if (!option) return stay;
  // The glasses pick one option at a time; multi-select questions still get an array.
  return nextQuestion(state, screen, {
    ...screen.answers,
    [question.id]: question.multiSelect ? [option.value] : option.value,
  });
}

type QuestionScreen = Extract<Screen, { kind: "question" }>;

function nextQuestion(state: AppState, screen: QuestionScreen, answers: Answers): Result {
  const request = state.view?.question;
  if (!request) return { state, effect: null };
  if (screen.index + 1 < request.questions.length) {
    return { state: { ...state, screen: { ...screen, index: screen.index + 1, answers } }, effect: null };
  }
  return {
    state: { ...state, screen: { kind: "inbox" }, view: null, notice: "answer sent" },
    effect: { kind: "answer", threadId: screen.threadId, requestId: request.requestId, answers },
  };
}

function confirm(state: AppState, screen: Extract<Screen, { kind: "confirm" }>, input: Input): Result {
  // Sending reaches an agent, so only a real list selection counts, never a stray tap.
  if (input.type !== "click" || input.listIndex === undefined) return { state, effect: null };
  const choice = input.listIndex;
  if (choice === 1) return listen(state, screen.target, screen.back);
  if (choice !== 0) return { state: { ...state, screen: screen.back }, effect: null };
  const { target, text } = screen;
  if (target.kind === "prompt") {
    return {
      state: { ...state, screen: { kind: "inbox" }, view: null, notice: "prompt sent" },
      effect: { kind: "prompt", threadId: target.threadId, message: text },
    };
  }
  if (target.kind === "launch") {
    return {
      state: { ...state, screen: { kind: "inbox" }, view: null, notice: "thread started" },
      effect: { kind: "launch", projectId: target.projectId, message: text },
    };
  }
  const question = state.view?.question?.questions[target.index];
  if (!question || screen.back.kind !== "question") return { state: { ...state, screen: screen.back }, effect: null };
  return nextQuestion(state, screen.back, { ...target.answers, [question.id]: question.multiSelect ? [text] : text });
}
