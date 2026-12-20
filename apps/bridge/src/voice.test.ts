import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { it, expect, vi } from "vitest";
import { Voice, transcribe } from "./voice.ts";
import type { T3Client } from "./t3.ts";

it("wraps G2 audio as a private WAV and removes both files after local transcription", async () => {
  let temp = "";
  const pcm = Buffer.alloc(16000, 37);
  const run = vi.fn(async (file: string, dir: string) => {
    temp = dir;
    expect(statSync(dir).mode & 0o077).toBe(0);
    expect(statSync(file).mode & 0o777).toBe(0o600);
    const wav = readFileSync(file);
    expect(wav.readUInt32LE(24)).toBe(16000);
    expect(wav.readUInt16LE(22)).toBe(1);
    expect(wav.readUInt16LE(34)).toBe(16);
    expect(wav.subarray(44)).toEqual(pcm);
    writeFileSync(join(dir, "recording.txt"), "  Looks good.\n");
  });
  expect(await transcribe(pcm, run)).toEqual({ text: "Looks good.", engine: "Whisper" });
  expect(run).toHaveBeenCalledTimes(1);
  expect(existsSync(temp)).toBe(false);
});

it.each(["empty", "missing", "error"])(
  "fails closed and removes the recording when Whisper output is %s",
  async (reason) => {
    let temp = "";
    await expect(
      transcribe(Buffer.alloc(32000), async (_file, dir) => {
        temp = dir;
        if (reason === "error") throw new Error("Whisper failed");
        if (reason === "empty") writeFileSync(join(dir, "recording.txt"), "  \n");
      }),
    ).rejects.toThrow();
    expect(existsSync(temp)).toBe(false);
  },
);

function setup(status: string) {
  const target = { threadId: "t", environmentId: "mac" };
  const thread = { ...target, activeRunId: status === "completed" ? null : "active", status };
  const item = { queuedRunId: "q", text: "Continue.", truncated: false };
  const call = vi.fn(async (name: string, args: { action?: string; text?: string }) => {
    if (name === "t3_thread_read") return { thread };
    if (name === "t3_thread_send") return { delivery: status === "running" ? "queued" : "started", runId: "q" };
    if (name === "t3_queue") {
      if (args.action === "list") return { items: [item], nextCursor: null };
      if (args.action === "read") return { ...item };
      if (args.action === "edit") item.text = args.text!;
      return { sequence: 1 };
    }
    throw Error(name);
  });
  const t3 = { call } as unknown as T3Client;
  const voice = new Voice(async () => ({ engine: "Whisper", text: "Continue." }));
  const act = (id: string, action: string, scope = "paired") => voice.act(t3, target, scope, id, action);
  return { thread, call, act, voice, target, t3, item };
}

it("queues the reviewed message once, then promotes that exact run without resending text", async () => {
  const { voice, act, call, target } = setup("running");
  const { id } = (await voice.preview("paired", Buffer.alloc(8000)))!;
  expect(await act(id, "send", "other")).toBeNull();
  expect(call).not.toHaveBeenCalled();
  expect(await Promise.all([act(id, "send"), act(id, "send")])).toEqual([{ delivery: "queued" }, null]);
  expect(call).toHaveBeenCalledWith("t3_thread_send", {
    ...target,
    clientRequestId: id,
    message: "Continue.",
    mode: "queue",
  });
  expect(await act(id, "steer")).toEqual({ delivery: "steered" });
  expect(await act(id, "steer")).toBeNull();
  expect(call).toHaveBeenCalledWith("t3_queue", {
    ...target,
    action: "promote_to_steer",
    queuedRunId: "q",
    targetRunId: "active",
  });
  expect(call).toHaveBeenCalledTimes(5);
});

it("will not steer into a different run or send a cancelled draft", async () => {
  const { voice, act, call, thread } = setup("running");
  const draft = async () => (await voice.preview("paired", Buffer.alloc(8000)))!.id;
  const cancelled = await draft();
  await act(cancelled, "cancel");
  expect(await act(cancelled, "send")).toBeNull();
  expect(call).not.toHaveBeenCalled();
  const id = await draft();
  await act(id, "send");
  thread.activeRunId = "other";
  expect(await act(id, "steer")).toBeNull();
  expect(call).toHaveBeenCalledTimes(3);
});
it.each([
  ["completed", "queue"],
  ["waiting", "auto"],
])("starts a message on %s", async (status, mode) => {
  const { voice, act, call } = setup(status);
  const { id } = (await voice.preview("paired", Buffer.alloc(8000)))!;
  expect(await act(id, "send")).toEqual({ delivery: "started" });
  expect(call).toHaveBeenCalledWith("t3_thread_send", expect.objectContaining({ mode }));
  expect(await act(id, "steer")).toBeNull();
});

it("reopens a live queued message even after a bridge restart, and edits it in place before steering", async () => {
  const { call, target, t3, item } = setup("running");
  item.text = "Old message";
  const voice = new Voice(async () => ({ engine: "Whisper", text: "New recording." }));
  const { queued } = await voice.queue(t3, target, "paired", 0);
  expect(queued?.text).toBe("Old message");
  const draft = (await voice.preview("paired", Buffer.alloc(8000)))!;
  expect(item.text).toBe("Old message");
  const replace = () => voice.act(t3, target, "paired", queued!.id, "replace", draft.id);
  expect(await Promise.all([replace(), replace()])).toEqual([{ delivery: "steered" }, null]);
  expect(item.text).toBe("New recording.");
  expect(call).toHaveBeenCalledWith("t3_queue", {
    ...target,
    action: "edit",
    queuedRunId: "q",
    text: "New recording.",
  });
  expect(call.mock.calls.map(([name, args]) => args.action ?? name)).toEqual([
    "list",
    "t3_thread_read",
    "t3_thread_read",
    "read",
    "edit",
    "read",
    "promote_to_steer",
  ]);
});

it("never overwrites another device's edit, a different scope, or a cancelled draft", async () => {
  const { call, target, t3, item, voice } = setup("running");
  const { queued } = await voice.queue(t3, target, "paired", 0);
  const draft = (await voice.preview("paired", Buffer.alloc(8000)))!;
  const replace = (id: string) => voice.act(t3, target, "paired", queued!.id, "replace", id);
  const wrong = (await voice.preview("other", Buffer.alloc(8000)))!;
  expect(await replace(wrong.id)).toBeNull();
  await voice.act(t3, target, "paired", draft.id, "cancel");
  expect(await replace(draft.id)).toBeNull();
  const updated = (await voice.preview("paired", Buffer.alloc(8000)))!;
  item.text = "Changed on desktop";
  expect(await replace(updated.id)).toBeNull();
  expect(item.text).toBe("Changed on desktop");
  expect(call.mock.calls.map(([name, args]) => args.action ?? name)).toEqual([
    "list",
    "t3_thread_read",
    "t3_thread_read",
    "read",
  ]);
});

it("displays full queue text, rejects an old menu selection and steers the current one", async () => {
  const { voice, t3, target, call } = setup("running");
  call.mockResolvedValueOnce({ items: [{ queuedRunId: "q", text: "Dev", truncated: true }], nextCursor: null });
  const first = await voice.queue(t3, target, "paired", 0);
  expect(first.queued?.text).toBe("Continue.");
  const second = await voice.queue(t3, target, "paired", 0);
  expect(await voice.act(t3, target, "paired", first.queued!.id, "steer")).toBeNull();
  expect(await voice.act(t3, target, "paired", second.queued!.id, "steer")).toEqual({ delivery: "steered" });
});

it("does not resend a replacement when the item leaves the queue during the edit", async () => {
  const { voice, t3, target, call, item, thread } = setup("running");
  item.text = "Old";
  const { queued } = await voice.queue(t3, target, "paired", 0);
  const draft = (await voice.preview("paired", Buffer.alloc(8000)))!;
  call
    .mockResolvedValueOnce({ thread })
    .mockResolvedValueOnce({ ...item })
    .mockResolvedValueOnce({ sequence: 1 })
    .mockRejectedValueOnce(Error("started"));
  expect(await voice.act(t3, target, "paired", queued!.id, "replace", draft.id)).toEqual({ delivery: "edited" });
  expect(call.mock.calls.at(-1)?.[1].action).toBe("read");
  expect(call.mock.calls.some(([name]) => name === "t3_thread_send")).toBe(false);
});
