import { WIZARD_AUDIO } from "@repo/schemas/minecraft/wizard";

// The Wizard's voice: ElevenLabs (v4 Turbo by default) streams 24 kHz PCM, which we turn
// into what Simple Voice Chat plays: 48 kHz mono s16le, in whole 20 ms frames.

/** Speaks a line; yields 48 kHz mono s16le PCM, each piece a whole number of frames. */
export type WizardTts = (text: string, signal: AbortSignal) => AsyncIterable<Int16Array>;

const FRAME = WIZARD_AUDIO.frameSamples;
/** Frames per piece handed on: 200 ms, about 25 KB of base64. */
const FRAMES_PER_PIECE = 10;

/** 24 kHz → 48 kHz by linear interpolation, across chunk boundaries (keeps the last sample and an odd byte). */
export class Upsampler {
  private last = 0;
  private started = false;
  private oddByte: number | null = null;

  /** Raw little-endian s16 bytes in, 48 kHz samples out. */
  push(bytes: Uint8Array): Int16Array {
    let data = bytes;
    if (this.oddByte !== null) {
      data = new Uint8Array(bytes.length + 1);
      data[0] = this.oddByte;
      data.set(bytes, 1);
      this.oddByte = null;
    }
    if (data.length % 2 === 1) {
      this.oddByte = data[data.length - 1]!;
      data = data.subarray(0, data.length - 1);
    }
    const count = data.length / 2;
    const out = new Int16Array(count * 2);
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    for (let i = 0; i < count; i++) {
      const sample = view.getInt16(i * 2, true);
      const previous = this.started ? this.last : sample;
      out[i * 2] = Math.round((previous + sample) / 2);
      out[i * 2 + 1] = sample;
      this.last = sample;
      this.started = true;
    }
    return out;
  }
}

/** Collects samples and hands them on in whole-frame pieces; flush() pads the tail with silence. */
export class Framer {
  private buffer = new Int16Array(0);

  push(samples: Int16Array): Int16Array[] {
    const merged = new Int16Array(this.buffer.length + samples.length);
    merged.set(this.buffer);
    merged.set(samples, this.buffer.length);
    const pieceSize = FRAME * FRAMES_PER_PIECE;
    const pieces: Int16Array[] = [];
    let offset = 0;
    while (merged.length - offset >= pieceSize) {
      pieces.push(merged.slice(offset, offset + pieceSize));
      offset += pieceSize;
    }
    this.buffer = merged.slice(offset);
    return pieces;
  }

  flush(): Int16Array[] {
    if (this.buffer.length === 0) return [];
    const frames = Math.ceil(this.buffer.length / FRAME);
    const padded = new Int16Array(frames * FRAME);
    padded.set(this.buffer);
    this.buffer = new Int16Array(0);
    return [padded];
  }
}

/** s16le bytes of a piece, as base64 for an audio.chunk. */
export function pcmBase64(samples: Int16Array): string {
  const bytes = new Uint8Array(samples.length * 2);
  const view = new DataView(bytes.buffer);
  for (let i = 0; i < samples.length; i++) view.setInt16(i * 2, samples[i]!, true);
  return Buffer.from(bytes).toString("base64");
}

/**
 * ElevenLabs streaming TTS. English, 24 kHz PCM, with a real-time model (`model`: eleven_v4_turbo, the more
 * expressive one, or eleven_flash_v2_5); first audio usually arrives in a few hundred milliseconds.
 */
export function createElevenLabsTts(opts: { apiKey: string; voiceId: string; model: string; language?: string | null; fetch?: typeof fetch }): WizardTts {
  const doFetch = opts.fetch ?? fetch;
  return async function* speak(text, signal) {
    const url = `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(opts.voiceId)}/stream?output_format=pcm_24000`;
    const response = await doFetch(url, {
      method: "POST",
      signal,
      headers: { "xi-api-key": opts.apiKey, "content-type": "application/json", accept: "audio/pcm" },
      body: JSON.stringify({
        text,
        model_id: opts.model,
        // null: no language_code, the model detects it from the text (villager chat lines are Dutch or English)
        ...(opts.language === null ? {} : { language_code: opts.language ?? "en" }),
        voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true },
      }),
    });
    if (!response.ok || !response.body) {
      const detail = await response.text().catch(() => "");
      throw new Error(`ElevenLabs answered ${response.status}: ${detail.slice(0, 200)}`);
    }
    const upsampler = new Upsampler();
    const framer = new Framer();
    const reader = response.body.getReader();
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value?.length) yield* framer.push(upsampler.push(value));
    }
    yield* framer.flush();
  };
}
