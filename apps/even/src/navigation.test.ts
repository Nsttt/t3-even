import { describe, expect, it } from "vitest";
import type { InboxEntry, ThreadView } from "@t3-even/shared/model";
import { finishAnswer, launchDestination, navigate } from "./navigation.ts";
import { buildPage, diffPage, type AppState } from "./screens.ts";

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
  reply: "word ".repeat(200),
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

  it("keeps the question in its own thread until submission succeeds, even with a second tap", () => {
    const state: AppState = {
      ...inbox,
      snapshot: { entries: [entry, { ...entry, threadId: "video" }], error: null },
      view: { ...view, question: { requestId: "r1", questions: [view.question!.questions[0]!] } },
      screen: { kind: "question", index: 0, threadId: "t1", answers: {} },
    };
    const chosen = navigate(state, { type: "click", listIndex: 1 });
    expect(chosen.effect).toMatchObject({ kind: "answer", threadId: "t1", answers: { scope: "mobile" } });
    const duplicate = navigate(chosen.state, { type: "click", listIndex: 1 });
    expect(duplicate.effect).toBeNull();
    expect(chosen.state.screen).toMatchObject({ kind: "question", threadId: "t1" });
    expect(chosen.state.notice).not.toBe("answer sent");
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
    expect(done.state.screen).toMatchObject({ kind: "question", submission: "sending" });
    expect(buildPage(done.state).texts[1]?.content).toContain("Sending");
    expect(finishAnswer(done.state, "video", "r1", 200)).toBe(done.state);
    expect(finishAnswer(done.state, "t1", "stale", 200)).toBe(done.state);
    for (const [status, expected] of [
      [403, "higher access"],
      [502, "not confirmed"],
      [409, "no longer pending"],
      [200, "Answer sent."],
    ] as const) {
      const result = finishAnswer(done.state, "t1", "r1", status);
      expect(buildPage(result).texts[1]?.content).toContain(expected);
      expect(navigate(result, { type: "click", listIndex: 1 }).effect).toBeNull();
      expect(navigate(result, { type: "double" }).effect).toEqual({ kind: "open", threadId: "t1" });
    }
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

describe("G2 session browsing", () => {
  it("shows connecting while waiting for the first snapshot", () => {
    const page = buildPage({ ...inbox, snapshot: { entries: [], error: "connecting" } });
    expect(page.texts[0]?.content).toMatch(/connecting/i);
    expect(page.texts[1]?.content).not.toContain("All clear");
  });

  it("uses swipe for paging and one tap for returning from any page", () => {
    const opened: AppState = {
      ...inbox,
      view: { ...view, question: null },
      screen: { kind: "thread", threadId: "t1", page: 0 },
    };
    const second = navigate(opened, { type: "next" }).state;
    expect(second.screen).toMatchObject({ page: 1 });
    for (const current of [
      opened,
      second,
      { ...opened, screen: { ...opened.screen, kind: "thread" as const, threadId: "t1", page: 999 } },
    ]) {
      expect(navigate(current, { type: "click" }).state.screen.kind).toBe("inbox");
      expect(buildPage(current).texts[0]?.content).toContain("Tap: list");
    }
  });

  it("offers session history even when there are no active threads", () => {
    const snapshot = { entries: [], error: null, canBrowse: true };
    const state = { ...inbox, snapshot };
    expect(buildPage(state).list?.items).toContain("All sessions >");
    expect(navigate(state, { type: "click", listIndex: 0 }).effect).toMatchObject({ kind: "browse", cursor: 0 });
  });
});

it("navigates history both ways and returns to the same session page", () => {
  const historical = {
    ...entry,
    threadId: "old",
    title: "Previous session",
    status: "completed",
    attention: "done" as const,
  };
  const state: AppState = { ...inbox, history: { entries: [historical], cursor: 12, nextCursor: 24, previous: [0] } };
  const click = (listIndex: number) => navigate(state, { type: "click", listIndex });
  expect(buildPage(state).list?.items).toEqual([
    "< Inbox",
    "< Newer",
    expect.stringContaining("Previous session"),
    "Older >",
  ]);
  expect(click(0).state.history).toBeUndefined();
  expect(click(1).effect).toEqual({ kind: "browse", cursor: 0, previous: [] });
  expect(click(3).effect).toEqual({ kind: "browse", cursor: 24, previous: [0, 12] });
  expect(click(2).effect).toEqual({ kind: "open", threadId: "old" });
  const read = { ...click(2).state, view: { ...view, entry: historical, question: null } };
  expect(navigate(read, { type: "click" }).state).toMatchObject({ screen: { kind: "inbox" }, history: { cursor: 12 } });
  expect(navigate(state, { type: "double" }).state.history).toBeUndefined();
});

it("returns to the answered thread immediately even after the inbox reorders or drops it", () => {
  const sent = finishAnswer(
    {
      ...inbox,
      snapshot: { entries: [], error: null },
      view,
      screen: { kind: "question", threadId: "t1", index: 1, answers: {}, submission: "sending" },
    },
    "t1",
    "r1",
    200,
  );
  const returned = navigate(sent, { type: "click" });
  expect(returned.state.screen).toEqual({ kind: "thread", threadId: "t1", page: 0 });
  expect(returned.effect).toEqual({ kind: "open", threadId: "t1" });
  expect(returned.state.view).toMatchObject({ question: null, reply: view.reply });
  expect(buildPage(sent).texts[1]?.content).toContain("return to the chat");
  expect(navigate(returned.state, { type: "click" }).state.screen.kind).toBe("inbox");
});

it("opens the completed chat for a fresh notification without following stale or running targets", () => {
  const launch = { id: "event", threadId: entry.threadId };
  const completed = { ...entry, status: "completed", attention: "done" as const };
  expect(launchDestination({ entries: [completed], error: null, launch })).toMatchObject({
    kind: "thread",
    threadId: entry.threadId,
  });
  expect(launchDestination({ entries: [{ ...completed, attention: "running" }], error: null, launch })).toBeUndefined();
  expect(
    launchDestination({ entries: [completed], error: null, launch: { ...launch, threadId: "other" } }),
  ).toBeUndefined();
});
