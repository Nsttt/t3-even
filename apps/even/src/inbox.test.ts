import { describe, expect, it, vi } from "vitest";
import { measureTextWrap } from "@evenrealities/pretext";
import type { EvenAppBridge } from "@evenrealities/even_hub_sdk";
import { Display } from "./display.ts";
import { lensFrame } from "./lens.ts";
import { ROWS, TEXT_WIDTH } from "./reader.ts";
import { buildPage, textMenuPage, type AppState } from "./screens.ts";

const entries = ["Demo video", "Build report", "Voice notes", "W".repeat(100)].map((title, i) => ({
  title: (i % 2 ? "[Desktop] " : "[Laptop] ") + title,
  machine: i % 2 ? "Desktop" : "Laptop",
  threadId: String(i),
  projectTitle: "Demo",
  status: "running",
  attention: i === 1 ? ("question" as const) : ("running" as const),
  updatedAt: "2026-12-19T12:00:00Z",
}));
const inbox: AppState = {
  screen: { kind: "inbox" },
  snapshot: { entries, canBrowse: true, error: null },
  view: null,
  notice: null,
};
function render(state: AppState, index: number) {
  return lensFrame(state, textMenuPage(buildPage(state), index), index, 0);
}
describe("G2 inbox transfers", () => {
  it("opens without a canvas and sends one native update per swipe, none for an unchanged poll", async () => {
    const text = vi.fn(async () => true);
    const image = vi.fn(async () => "success");
    const bridge = {
      createStartUpPageContainer: async () => 0,
      textContainerUpgrade: text,
      updateImageRawData: image,
    } as unknown as EvenAppBridge;
    const display = new Display();
    await display.draw(bridge, render(inbox, 0), true, true);
    expect(image).not.toHaveBeenCalled();
    for (const index of [1, 2, 3, 4, 3, 2, 1, 0]) {
      text.mockClear();
      await display.draw(bridge, render(inbox, index), false, false);
      await display.draw(bridge, render(inbox, index), false, false);
      expect(text).toHaveBeenCalledTimes(1);
      expect(image).not.toHaveBeenCalled();
    }
  });
  it("fits the firmware rows and keeps the selected thread, status and machine together", () => {
    const frame = render(inbox, 1);
    expect(frame.body).toContain("Build report");
    expect(frame.body).toContain("Needs reply");
    expect(frame.body).toContain("Desktop");
    for (const index of [0, 1, 2, 3, 4]) {
      const { header, body } = render(inbox, index);
      expect(measureTextWrap(body, TEXT_WIDTH).lineCount).toBeLessThanOrEqual(ROWS);
      expect(measureTextWrap(header, TEXT_WIDTH).lineCount).toBe(1);
    }
    expect(render(inbox, 4).body).toContain("All sessions");
  });

  it("keeps history and filtered questions native, including paging controls", () => {
    const history = { ...inbox, history: { entries, cursor: 4, previous: [0], nextCursor: 8 } };
    for (const [i, title] of [
      "Back to inbox",
      "Newer sessions",
      "Demo video",
      "Build report",
      "Voice notes",
      "WWW",
      "Older sessions",
    ].entries()) {
      const frame = render(history, i);
      expect(frame.images).toEqual([]);
      expect(frame.body).toContain("▶  " + title);
      expect(measureTextWrap(frame.body, TEXT_WIDTH).lineCount).toBeLessThanOrEqual(ROWS);
    }
    const questions = render({ ...inbox, questionsOnly: true }, 0);
    expect(questions.header).toContain("Questions");
    expect(questions.body).toContain("▶  Build report");
    expect(questions.body).not.toContain("Demo video");
  });
  it("clears graphical tiles once before returning to native text, never on the next swipe", async () => {
    const calls: string[] = [];
    const bridge = {
      createStartUpPageContainer: async () => 0,
      updateImageRawData: async () => {
        calls.push("image");
        return "success";
      },
      textContainerUpgrade: async () => {
        calls.push("text");
        return true;
      },
    } as unknown as EvenAppBridge;
    const display = new Display();
    const list = render(inbox, 0);
    await display.draw(bridge, { ...list, header: " ", body: " ", images: Array(4).fill("AQ==") }, true, false);
    calls.length = 0;
    vi.stubGlobal("document", {
      createElement: () => ({
        getContext: () => ({ fillRect: vi.fn() }),
        toDataURL: () => "data:image/png;base64,AA==",
      }),
    });
    try {
      await display.draw(bridge, list, false, false);
    } finally {
      vi.unstubAllGlobals();
    }
    expect(calls).toEqual(["image", "image", "image", "image", "text", "text"]);
    calls.length = 0;
    await display.draw(bridge, render(inbox, 1), false, false);
    expect(calls).toEqual(["text"]);
  });
});
