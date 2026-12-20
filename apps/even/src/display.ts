import {
  CreateStartUpPageContainer,
  ImageContainerProperty,
  ImageRawDataUpdate,
  ImageRawDataUpdateResult,
  StartUpPageCreateResult,
  TextContainerProperty,
  TextContainerUpgrade,
  type EvenAppBridge,
} from "@evenrealities/even_hub_sdk";
import { createCanvas, tiles, type Frame } from "./lens.ts";
import { BODY_HEIGHT, BODY_Y, BOTTOM, TEXT_WIDTH, TOP } from "./reader.ts";

const names = { 1: "header", 2: "body", 7: "footer" } as const;
function content(id: keyof typeof names, text: string) {
  return { containerID: id, containerName: names[id], content: text };
}
export function layout(header = "T3", body = " ", footer = " ") {
  const imageObject = tiles.map((tile) => new ImageContainerProperty(tile));
  const textObject = [
    new TextContainerProperty({
      ...content(1, header),
      xPosition: 8,
      yPosition: 0,
      width: TEXT_WIDTH,
      height: TOP,
      paddingLength: 0,
      isEventCapture: 0,
      zOrderIndex: 5,
    }),
    new TextContainerProperty({
      ...content(2, body),
      xPosition: 8,
      yPosition: BODY_Y,
      width: TEXT_WIDTH,
      height: BODY_HEIGHT,
      paddingLength: 0,
      isEventCapture: 1,
      zOrderIndex: 6,
    }),
    new TextContainerProperty({
      ...content(7, footer),
      xPosition: 34,
      yPosition: 288 - BOTTOM,
      width: 534,
      height: BOTTOM,
      paddingLength: 0,
      isEventCapture: 0,
      zOrderIndex: 7,
    }),
  ];
  return { containerTotalNum: imageObject.length + textObject.length, imageObject, textObject };
}

let blackTile: string | undefined;
function blankImage() {
  if (!blackTile) {
    const tile = createCanvas(288, 144);
    tile.getContext("2d")!.fillRect(0, 0, 288, 144);
    blackTile = tile.toDataURL("image/png").split(",")[1]!;
  }
  return blackTile;
}

// Keep one startup layout for the whole session. Only dirty quadrants cross BLE.
// In particular, a status change must not reset the native reader's scroll offset.
export class Display {
  #previous?: Frame;
  async draw(bridge: EvenAppBridge, frame: Frame, startup: boolean, redraw: boolean) {
    if (startup) {
      const page = layout(frame.header, frame.body, frame.footer);
      if (
        (await bridge.createStartUpPageContainer(new CreateStartUpPageContainer(page))) !==
        StartUpPageCreateResult.success
      )
        throw new Error("Layout rejected");
      // The SDK already placed the native text and all image slots start empty.
      this.#previous = { ...frame, images: [] };
    }
    const old = this.#previous;
    const force = redraw && !startup;
    async function change(id: keyof typeof names, value: string) {
      const ok = await bridge.textContainerUpgrade(new TextContainerUpgrade(content(id, value)));
      if (!ok) throw new Error("Text rejected");
    }
    async function updateText() {
      if (force || old?.header !== frame.header) await change(1, frame.header);
      if (force || old?.body !== frame.body) await change(2, frame.body);
      if (force || old?.footer !== frame.footer) await change(7, frame.footer ?? " ");
    }
    // When leaving a graphical screen, erase its tiles before showing the
    // native list so the two sets of titles never overlap. Never rebuild on Android.
    const clearing = !frame.images.length && !!old?.images.length;
    if (!clearing) await updateText();
    for (const [i, tile] of tiles.entries()) {
      const image = frame.images[i];
      if (image === undefined && !clearing) continue;
      if (!force && old?.images[i] === image) continue;
      const bytes = Uint8Array.from(atob(image ?? blankImage()), (ch) => ch.charCodeAt(0));
      const update = new ImageRawDataUpdate({
        containerID: tile.containerID,
        containerName: tile.containerName,
        imageData: bytes,
      });
      if ((await bridge.updateImageRawData(update)) !== ImageRawDataUpdateResult.success)
        throw new Error("Image rejected");
    }
    if (clearing) await updateText();
    this.#previous = frame;
  }
}
