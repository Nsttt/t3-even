/** The G2 and phone microphones both deliver 16 kHz, signed 16-bit little-endian mono PCM. */
export const SAMPLE_RATE = 16_000;
const BYTES_PER_SECOND = SAMPLE_RATE * 2;
export const MAX_AUDIO_SECONDS = 60;
export const MAX_AUDIO_BYTES = MAX_AUDIO_SECONDS * BYTES_PER_SECOND;
// Shorter than this is a stray tap, and transcription services tend to invent words for silence.
export const MIN_AUDIO_BYTES = BYTES_PER_SECOND / 2;

export interface Transcriber {
  /** Describes where audio goes, for the startup log. Never includes the key. */
  readonly destination: string;
  transcribe(pcm: Buffer, signal?: AbortSignal): Promise<string>;
}

export class TranscriptionError extends Error {}

/**
 * Voice prompts stay off until the bridge owner names a speech-to-text endpoint. Any service that
 * speaks OpenAI's `/audio/transcriptions` API works, including a local Whisper server.
 */
export function transcriberFromEnv(env: NodeJS.ProcessEnv = process.env): Transcriber | undefined {
  const url = env.T3_EVEN_STT_URL?.trim();
  if (!url) return undefined;
  const base = new URL(url.endsWith("/") ? url : url + "/");
  if (!["http:", "https:"].includes(base.protocol) || base.username || base.password || base.search || base.hash) {
    throw new Error("T3_EVEN_STT_URL must be an http(s) base URL such as https://api.openai.com/v1.");
  }
  return new OpenAiTranscriber(base, {
    key: env.T3_EVEN_STT_KEY?.trim() || undefined,
    model: env.T3_EVEN_STT_MODEL?.trim() || "whisper-1",
    language: env.T3_EVEN_STT_LANGUAGE?.trim() || undefined,
  });
}

export class OpenAiTranscriber implements Transcriber {
  readonly destination: string;
  readonly #endpoint: URL;
  readonly #options: { key?: string; model: string; language?: string };
  readonly #fetch: typeof fetch;

  constructor(base: URL, options: { key?: string; model: string; language?: string }, fetcher: typeof fetch = fetch) {
    this.#endpoint = new URL("audio/transcriptions", base);
    this.destination = `${this.#endpoint.origin} (${options.model})`;
    this.#options = options;
    this.#fetch = fetcher;
  }

  async transcribe(pcm: Buffer, signal?: AbortSignal): Promise<string> {
    const form = new FormData();
    form.set("file", new Blob([new Uint8Array(wav(pcm))], { type: "audio/wav" }), "prompt.wav");
    form.set("model", this.#options.model);
    form.set("response_format", "json");
    if (this.#options.language) form.set("language", this.#options.language);
    const response = await this.#fetch(this.#endpoint, {
      method: "POST",
      body: form,
      redirect: "error",
      signal: signal ?? AbortSignal.timeout(30_000),
      headers: this.#options.key ? { authorization: `Bearer ${this.#options.key}` } : {},
    });
    if (!response.ok) throw new TranscriptionError(`Speech-to-text returned HTTP ${response.status}.`);
    const body = (await response.json()) as { text?: unknown };
    if (typeof body.text !== "string") throw new TranscriptionError("Speech-to-text returned no text.");
    return body.text.replace(/\s+/g, " ").trim();
  }
}

/** Wraps raw PCM in a 44-byte RIFF header so any transcription service can read it. */
export function wav(pcm: Buffer): Buffer {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + pcm.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(SAMPLE_RATE, 24);
  header.writeUInt32LE(BYTES_PER_SECOND, 28);
  header.writeUInt16LE(2, 32); // block align
  header.writeUInt16LE(16, 34); // bits per sample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(pcm.length, 40);
  return Buffer.concat([header, pcm]);
}
