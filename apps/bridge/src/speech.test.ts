import { describe, expect, it } from "vitest";
import { OpenAiTranscriber, transcriberFromEnv, TranscriptionError, wav } from "./speech.ts";

describe("speech-to-text", () => {
  it("stays off unless the bridge owner names an endpoint", () => {
    expect(transcriberFromEnv({})).toBeUndefined();
    expect(() => transcriberFromEnv({ T3_EVEN_STT_URL: "ftp://stt.test/v1" })).toThrow();
    expect(() => transcriberFromEnv({ T3_EVEN_STT_URL: "https://user:pw@stt.test/v1" })).toThrow();
    expect(transcriberFromEnv({ T3_EVEN_STT_URL: "https://stt.test/v1", T3_EVEN_STT_KEY: "sk" })?.destination).toBe(
      "https://stt.test (whisper-1)",
    );
  });

  it("wraps PCM in a 16 kHz mono 16-bit WAV header", () => {
    const file = wav(Buffer.alloc(320));
    expect(file.length).toBe(364);
    expect(file.toString("ascii", 0, 4)).toBe("RIFF");
    expect(file.toString("ascii", 8, 12)).toBe("WAVE");
    expect(file.readUInt16LE(22)).toBe(1);
    expect(file.readUInt32LE(24)).toBe(16_000);
    expect(file.readUInt16LE(34)).toBe(16);
    expect(file.readUInt32LE(40)).toBe(320);
  });

  it("posts a WAV file to the OpenAI-compatible endpoint and tidies the text", async () => {
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const fetcher = (async (url: URL, init: RequestInit) => {
      requests.push({ url: url.href, init });
      return Response.json({ text: "  Run the\n tests  " });
    }) as unknown as typeof fetch;
    const transcriber = new OpenAiTranscriber(
      new URL("https://stt.test/v1/"),
      { key: "sk", model: "whisper-1", language: "en" },
      fetcher,
    );
    expect(await transcriber.transcribe(Buffer.alloc(64))).toBe("Run the tests");
    const [request] = requests;
    expect(request?.url).toBe("https://stt.test/v1/audio/transcriptions");
    expect(request?.init.headers).toEqual({ authorization: "Bearer sk" });
    const form = request?.init.body as FormData;
    expect(form.get("model")).toBe("whisper-1");
    expect(form.get("language")).toBe("en");
    expect((form.get("file") as File).type).toBe("audio/wav");
  });

  it("reports a failed service without leaking its response", async () => {
    const fetcher = (async () => new Response("quota exceeded for key sk-123", { status: 429 })) as typeof fetch;
    const transcriber = new OpenAiTranscriber(new URL("https://stt.test/v1/"), { model: "whisper-1" }, fetcher);
    await expect(transcriber.transcribe(Buffer.alloc(64))).rejects.toThrow(
      new TranscriptionError("Speech-to-text returned HTTP 429."),
    );
  });
});
