import { describe, expect, it } from "vitest";
import type { InboxEntry, ThreadEntry, ThreadView } from "@t3-even/shared/model";
import { navigate } from "./navigation.ts";
import { buildPage, diffPage, NEW_THREAD_ITEM, PROJECTS_ITEM, type AppState } from "./screens.ts";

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

describe("browsing and voice", () => {
  const voice: AppState = { ...inbox, snapshot: { ...inbox.snapshot, voice: true } };
  const idle: ThreadEntry = { ...entry, threadId: "t2", title: "Old idea", status: "idle", attention: "idle" };

  it("opens projects from the last inbox row, even when the inbox is empty", () => {
    expect(buildPage(inbox).list?.items.at(-1)).toBe(PROJECTS_ITEM);
    const empty: AppState = { ...inbox, snapshot: { entries: [], error: null } };
    expect(buildPage(empty).list?.items).toEqual([PROJECTS_ITEM]);
    const opened = navigate(empty, { type: "click", listIndex: 0 });
    expect(opened.effect).toEqual({ kind: "projects" });
    expect(buildPage(opened.state).texts[1]?.content).toBe("Loading...");
  });

  it("walks projects to a thread and back the same way", () => {
    let state: AppState = { ...voice, screen: { kind: "projects" }, projects: [{ projectId: "p", title: "web" }] };
    const project = navigate(state, { type: "click", listIndex: 0 });
    expect(project.effect).toEqual({ kind: "threads", projectId: "p" });
    state = { ...project.state, browse: { projectId: "p", entries: [idle] } };
    expect(buildPage(state).list?.items).toEqual([NEW_THREAD_ITEM, "· Old idea"]);
    const thread = navigate(state, { type: "click", listIndex: 1 });
    expect(thread.effect).toEqual({ kind: "open", threadId: "t2" });
    expect(navigate(thread.state, { type: "double" }).state.screen).toEqual({
      kind: "project",
      projectId: "p",
      title: "web",
    });
  });

  it("hides the new-thread row when the bridge has no speech-to-text", () => {
    const state: AppState = {
      ...inbox,
      screen: { kind: "project", projectId: "p", title: "web" },
      browse: { projectId: "p", entries: [idle] },
    };
    expect(buildPage(state).list?.items).toEqual(["· Old idea"]);
  });

  it("starts a thread by voice after confirming the transcript", () => {
    const state: AppState = {
      ...voice,
      screen: { kind: "project", projectId: "p", title: "web" },
      browse: { projectId: "p", entries: [] },
    };
    const listening = navigate(state, { type: "click", listIndex: 0 });
    expect(listening.effect).toEqual({ kind: "listen" });
    const waiting = navigate(listening.state, { type: "click" });
    expect(waiting.effect).toEqual({ kind: "transcribe" });
    const screen = waiting.state.screen;
    if (screen.kind !== "voice") throw new Error("expected voice");
    const confirm: AppState = {
      ...waiting.state,
      screen: { kind: "confirm", target: screen.target, back: screen.back, text: "Add dark mode" },
    };
    expect(buildPage(confirm).list?.items).toEqual(["Send", "Speak again", "Cancel"]);
    expect(navigate(confirm, { type: "click" }).effect).toBeNull();
    expect(navigate(confirm, { type: "click", listIndex: 1 }).effect).toEqual({ kind: "listen" });
    expect(navigate(confirm, { type: "click", listIndex: 2 }).state.screen).toEqual(state.screen);
    const sent = navigate(confirm, { type: "click", listIndex: 0 });
    expect(sent.effect).toEqual({ kind: "launch", projectId: "p", message: "Add dark mode" });
    expect(sent.state.notice).toBe("thread started");
  });

  it("replies to a thread by voice, and still pages by swiping", () => {
    const replyView: ThreadView = { ...view, question: null };
    const state: AppState = { ...voice, view: replyView, screen: { kind: "thread", threadId: "t1", page: 0 } };
    expect(navigate(state, { type: "next" }).state.screen).toMatchObject({ page: 1 });
    const listening = navigate(state, { type: "click" });
    expect(listening.state.screen).toMatchObject({ kind: "voice", phase: "listening", target: { kind: "prompt" } });
    const cancelled = navigate(listening.state, { type: "double" });
    expect(cancelled.effect).toEqual({ kind: "stopListening" });
    expect(cancelled.state.screen).toEqual(state.screen);
  });

  it("answers a typed question by voice", () => {
    const typed: ThreadView = {
      ...view,
      question: {
        requestId: "r2",
        questions: [{ id: "name", header: "Name", question: "Branch name?", options: [], multiSelect: false }],
      },
    };
    const state: AppState = {
      ...voice,
      view: typed,
      screen: { kind: "question", threadId: "t1", index: 0, answers: {} },
    };
    expect(buildPage(state).texts[1]?.content).toContain("Tap to answer by voice.");
    const listening = navigate(state, { type: "click" });
    const screen = listening.state.screen;
    if (screen.kind !== "voice") throw new Error("expected voice");
    const confirm: AppState = {
      ...listening.state,
      screen: { kind: "confirm", target: screen.target, back: screen.back, text: "fix-queue" },
    };
    expect(navigate(confirm, { type: "click", listIndex: 0 }).effect).toEqual({
      kind: "answer",
      threadId: "t1",
      requestId: "r2",
      answers: { name: "fix-queue" },
    });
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
