import { describe, expect, it, vi } from "vitest";
import { validateEvenHubPageContainer, type EvenAppBridge } from "@evenrealities/even_hub_sdk";
import { getTextWidth } from "@evenrealities/pretext";
import { lensFrame } from "./lens.ts";
import { buildPage, type AppState } from "./screens.ts";
import { Dictation, type VoicePage } from "./voice.ts";
import { Display, layout } from "./display.ts";
import { BODY_HEIGHT, BODY_Y, TOP, BOTTOM, readingWindow, wrapLines } from "./reader.ts";

describe("G2 reader", () => {
  it("keeps the header and footer outside an eight-line native surface", () => {
    const shape = layout();
    expect(validateEvenHubPageContainer(shape)).toEqual({ valid: true });
    expect(shape.textObject.filter((t) => t.isEventCapture)).toHaveLength(1);
    expect(shape.imageObject).toHaveLength(4);
    expect(shape.textObject.find((t) => t.containerName === "footer")).toMatchObject({
      yPosition: 288 - BOTTOM,
      height: BOTTOM,
      isEventCapture: 0,
    });
    expect(BODY_Y).toBeGreaterThanOrEqual(TOP);
    expect(BODY_Y + BODY_HEIGHT).toBeLessThanOrEqual(288 - BOTTOM);
    expect(BODY_HEIGHT).toBe(8 * 27);
    for (const img of shape.imageObject) {
      expect(img.width).toBeLessThanOrEqual(288);
      expect(img.height).toBeLessThanOrEqual(144);
    }
  });
  it("leaves long but supported replies intact for the firmware, even at the boundary", () => {
    const text = Array.from({ length: 30 }, (_, i) => i + " Türkçe bir örnek cümle.").join("\n");
    expect(readingWindow(text, 20)).toEqual({ native: true, text, last: 0, line: 0 });
  });
  it("slides the window by a single line forwards and backwards for very large replies", () => {
    const rows = Array.from({ length: 120 }, (_, i) => i + " Starting point");
    const text = rows.join("\n");
    expect(readingWindow(text, 0).text.split("\n")).toEqual(rows.slice(0, 8));
    expect(readingWindow(text, 1).text.split("\n")).toEqual(rows.slice(1, 9));
    expect(readingWindow(text, -4).line).toBe(0);
    expect(readingWindow(text, 999).text.split("\n")).toEqual(rows.slice(-8));
    expect(readingWindow(text, 999).last).toBe(112);
  });
  it("keeps paragraphs and splits long strings without losing characters", () => {
    expect(wrapLines("one two\n\nöğrenci🔍", 4, (s) => Array.from(s).length)).toEqual([
      "one",
      "two",
      "",
      "öğre",
      "nci🔍",
    ]);
  });
  it("shows the startup message before sending any images and refreshes without a rebuild", async () => {
    const image = vi.fn(async () => "success"),
      text = vi.fn(async () => true),
      create = vi.fn(async () => 0);
    const bridge = {
      createStartUpPageContainer: create,
      updateImageRawData: image,
      textContainerUpgrade: text,
    } as unknown as EvenAppBridge;
    const driver = new Display();
    const frame = { header: "Connecting", body: "Loading", images: [], last: 0, line: 0 };
    await driver.draw(bridge, frame, true, true);
    expect(image).not.toHaveBeenCalled();
    await driver.draw(bridge, frame, false, true);
    expect(image).not.toHaveBeenCalled();
    expect(text).toHaveBeenCalledTimes(3);
    expect(create).toHaveBeenCalledTimes(1);
  });
  it("changes only dirty tiles and never resends identical body text while scrolling", async () => {
    const image = vi.fn(async () => "success"),
      text = vi.fn(async () => true);
    const bridge = {
      createStartUpPageContainer: async () => 0,
      updateImageRawData: image,
      textContainerUpgrade: text,
    } as unknown as EvenAppBridge;
    const driver = new Display();
    const frame = { header: " ", body: "Test", images: ["AA==", "AA==", "AA==", "AA=="], last: 0, line: 0 };
    await driver.draw(bridge, frame, true, false);
    expect(image).toHaveBeenCalledTimes(4);
    text.mockClear();
    image.mockClear();
    await driver.draw(bridge, { ...frame, images: ["AQ==", ...frame.images.slice(1)] }, false, false);
    expect(text).not.toHaveBeenCalled();
    expect(image).toHaveBeenCalledTimes(1);
    image.mockClear();
    await driver.draw(bridge, { ...frame, images: ["AQ==", ...frame.images.slice(1)], body: "Next" }, false, false);
    expect(image).not.toHaveBeenCalled();
    expect(text).toHaveBeenCalledTimes(1);
  });

  it.each(["Short reply", "Voice notes and a long reply.\n".repeat(100)])(
    "keeps the thread and changes only footer text through recording and cancel (%#)",
    async (reply) => {
      const entry = {
        threadId: "x",
        title: "Voice notes",
        projectTitle: "Demo",
        status: "done",
        attention: "done" as const,
        updatedAt: "now",
      };
      const state: AppState = {
        screen: { kind: "thread", threadId: "x", page: 0 },
        view: { entry, reply, question: null, prompt: null },
        snapshot: { entries: [entry], error: null, canVoice: true },
        notice: null,
      };
      const offset = reply.length > 300 ? 7 : 0;
      const actions: string[] = [];
      const bridge = {
        createStartUpPageContainer: async () => 0,
        audioControl: async () => true,
        updateImageRawData: async () => {
          actions.push("image");
          return "success";
        },
        textContainerUpgrade: async (t: { containerName: string }) => {
          actions.push(t.containerName);
          return true;
        },
      } as unknown as EvenAppBridge;
      const display = new Display();
      const pages: (VoicePage | undefined)[] = [];
      const recorder = new Dictation(
        bridge,
        async <T>() => ({ queued: null }) as T,
        "/demo",
        (page) => pages.push(page),
      );
      await recorder.start();
      recorder.input({ type: "double" });
      expect(pages).toHaveLength(4);
      const noop = () => {};
      const context = {
        beginPath: noop,
        roundRect: noop,
        fill: noop,
        stroke: noop,
        moveTo: noop,
        lineTo: noop,
        fillText: noop,
        save: noop,
        translate: noop,
        scale: noop,
        restore: noop,
        arc: noop,
        drawImage: noop,
        measureText: (s: string) => ({ width: getTextWidth(s) }),
      };
      vi.stubGlobal("document", {
        createElement: () => ({ getContext: () => context, toDataURL: () => "data:image/png;base64,AQ==" }),
      });
      const initial = (() => {
        try {
          return lensFrame(state, buildPage(state), 0, offset);
        } finally {
          vi.unstubAllGlobals();
        }
      })();
      await display.draw(bridge, initial, true, false);
      actions.length = 0;
      for (const [i, voice] of pages.entries()) {
        const next = { ...state, voice };
        const frame = lensFrame(next, buildPage(next), 0, offset);
        expect(frame.footer).toContain(["Checking", "Starting", "Stop", "Record"][i]);
        expect(getTextWidth(frame.footer!)).toBeLessThanOrEqual(534);
        expect(frame.body).toBe(initial.body);
        expect(frame.line).toBe(offset);
        expect(frame.images).toBe(initial.images);
        await display.draw(bridge, frame, false, false);
      }
      expect(actions).toEqual(["footer", "footer", "footer", "footer"]);
    },
  );
});
