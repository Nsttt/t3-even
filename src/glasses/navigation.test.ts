import { describe, expect, it } from "vitest";
import type { InboxEntry, ThreadView } from "../shared/model.ts";
import { navigate } from "./navigation.ts";
import { buildPage, diffPage, PAGE_CHARS, type AppState } from "./screens.ts";

const entry: InboxEntry = {
  threadId: "t1",
  projectTitle: "t3code",
  title: "Fix the queue",
  status: "waiting",
  attention: "question",
  updatedAt: "2026-10-26T10:00:00Z",
};

const view: ThreadView = {
  entry,
  prompt: "Fix it",
  reply: "word ".repeat(PAGE_CHARS / 2),
  question: {
    requestId: "r1",
    questions: [
      {
        id: "scope",
        header: "Scope",
        question: "Which part?",
        options: [
          { label: "Web", value: "web" },
          { label: "Mobile", value: "mobile" },
        ],
        multiSelect: false,
      },
      {
        id: "tests",
        header: "Tests",
        question: "Add tests?",
        options: [{ label: "Yes", value: "yes" }],
        multiSelect: true,
      },
    ],
  },
};

const inbox: AppState = {
  snapshot: { entries: [entry], error: null },
  screen: { kind: "inbox" },
  view: null,
  notice: null,
};

describe("navigate", () => {
  it("exits from the root page on double tap, as Even Hub requires", () => {
    expect(navigate(inbox, { type: "double" }).effect).toEqual({ kind: "exit" });
  });

  it("opens the tapped thread and goes back on double tap", () => {
    const opened = navigate(inbox, { type: "click", listIndex: 0 });
    expect(opened.effect).toEqual({ kind: "open", threadId: "t1" });
    const back = navigate({ ...opened.state, view }, { type: "double" });
    expect(back.state.screen).toEqual({ kind: "inbox" });
  });

  it("pages a long reply without running past either end", () => {
    let state: AppState = { ...inbox, view, screen: { kind: "thread", threadId: "t1", page: 0 } };
    state = navigate(state, { type: "prev" }).state;
    expect(state.screen).toMatchObject({ page: 0 });
    for (let index = 0; index < 10; index++) state = navigate(state, { type: "next" }).state;
    const last = state.screen.kind === "thread" ? state.screen.page : -1;
    expect(last).toBeGreaterThan(0);
    expect(navigate(state, { type: "next" }).state.screen).toMatchObject({ page: last });
  });

  it("walks every question and sends option values, wrapping multi-select in an array", () => {
    let state: AppState = { ...inbox, view, screen: { kind: "thread", threadId: "t1", page: 0 } };
    state = navigate(state, { type: "click" }).state;
    expect(state.screen.kind).toBe("question");
    state = navigate(state, { type: "click", listIndex: 1 }).state;
    const done = navigate(state, { type: "click", listIndex: 0 });
    expect(done.effect).toEqual({
      kind: "answer",
      threadId: "t1",
      requestId: "r1",
      answers: { scope: "mobile", tests: ["yes"] },
    });
    expect(done.state.screen).toEqual({ kind: "inbox" });
  });
});

describe("diffPage", () => {
  it("updates the header in place when only counts change", () => {
    const before = buildPage(inbox);
    const after = buildPage({ ...inbox, notice: "answer sent" });
    expect(diffPage(before, after)).toMatchObject({ kind: "update", texts: [{ name: "header" }] });
  });

  it("rebuilds when the list changes, since list items cannot update in place", () => {
    const before = buildPage(inbox);
    const after = buildPage({ ...inbox, snapshot: { entries: [{ ...entry, attention: "done" }], error: null } });
    expect(diffPage(before, after)).toEqual({ kind: "rebuild" });
  });

  it("does nothing when the page is unchanged", () => {
    expect(diffPage(buildPage(inbox), buildPage(inbox))).toEqual({ kind: "none" });
  });
});
