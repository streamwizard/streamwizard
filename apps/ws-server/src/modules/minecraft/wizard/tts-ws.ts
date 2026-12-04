import { Framer, Upsampler } from "./tts";

// His voice while his answer is still being written: the ElevenLabs text-to-speech WebSocket (stream-input). The
// socket opens when a turn starts, alongside the brain call, so connecting costs nothing; speech text goes in as it
// streams out of the brain, and audio (24 kHz PCM) comes back about 0.1 s after the first words (auto_mode). It also
// says when each character is spoken (sync_alignment), so an interruption knows how far he got. Measured 2026-11-14
// with eleven_flash_v2_5: first audio 121 ms after the first text with auto_mode, 416 ms without. The WebSocket only
// takes the flash and multilingual models (not v3 / v4).

/** One line being spoken as it is written. */
export interface LiveTtsSession {
  /** More of the line. Queued until the socket is open. */
  push(text: string): void;
  /** The line is complete: the rest is spoken, then `frames` ends. */
  end(): void;
  /** Stop now: nothing more is spoken, `frames` ends. */
  abort(): void;
  /** 48 kHz mono s16le, each piece a whole number of 20 ms frames. Throws if the voice fails. */
  frames: AsyncIterable<Int16Array>;
  /** The text spoken in the first `ms` milliseconds of the audio (by the alignment). */
  spokenBy(ms: number): string;
  /** Characters with timings so far (false: no alignment arrived). */
  aligned(): boolean;
}

export interface LiveTts {
  open(): LiveTtsSession;
}

/** The little of a WebSocket we use; Bun's fits, tests pass a fake. */
export interface TtsSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
}

export type TtsConnect = (url: string, headers: Record<string, string>) => TtsSocket;

/** Models the stream-input WebSocket speaks. */
export function liveTtsSupports(model: string): boolean {
  return /^eleven_(flash|turbo|multilingual)_v2/.test(model);
}

const OPEN = 1;
/** Without a clause end, text goes to the voice at a word boundary once this much is waiting. */
const MAX_WAIT_CHARS = 50;
/** A clause ends here: punctuation followed by a space. */
const CLAUSE_END = /[.!?,;:\u2014](?=\s)/g;

/**
 * Cuts streamed text into pieces the voice can say well. The brain's deltas split words ("chann" + "el"), and the
 * voice speaks each piece it gets on its own, so a split word comes out as two broken ones (heard 2026-11-14: "De
 * ragged here by your sh- ads shun", at twice the length). So text waits for the end of a clause, or for a word
 * boundary once enough is waiting; every piece ends with a space, as the API wants.
 */
export class TextChunker {
  private buffer = "";

  /** More text; returns the pieces ready to be spoken now. */
  push(text: string): string[] {
    this.buffer += text;
    const out: string[] = [];
    let end = -1;
    for (const match of this.buffer.matchAll(CLAUSE_END)) end = match.index + 1;
    if (end > 0) {
      out.push(this.take(end));
    } else if (this.buffer.length >= MAX_WAIT_CHARS) {
      const space = this.buffer.lastIndexOf(" ");
      if (space > 0) out.push(this.take(space));
    }
    return out;
  }

  /** Whatever is left, at the end of the line. */
  flush(): string | null {
    const rest = this.buffer.trim();
    this.buffer = "";
    return rest ? `${rest} ` : null;
  }

  private take(end: number): string {
    const piece = this.buffer.slice(0, end).trim();
    this.buffer = this.buffer.slice(end).replace(/^\s+/, "");
    return `${piece} `;
  }
}
/** 24 kHz s16 mono: bytes per millisecond. */
const BYTES_PER_MS = 48;

const defaultConnect: TtsConnect = (url, headers) => new WebSocket(url, { headers } as unknown as string[]) as unknown as TtsSocket;

export function createElevenLabsLiveTts(opts: { apiKey: string; voiceId: string; model: string; language?: string; connect?: TtsConnect }): LiveTts {
  const connect = opts.connect ?? defaultConnect;
  return {
    open() {
      const params = new URLSearchParams({
        model_id: opts.model,
        output_format: "pcm_24000",
        language_code: opts.language ?? "en",
        sync_alignment: "true",
        auto_mode: "true",
        inactivity_timeout: "30",
      });
      const socket = connect(`wss://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(opts.voiceId)}/stream-input?${params}`, { "xi-api-key": opts.apiKey });

      const queue: string[] = [];
      let open = false;
      let closed = false;
      let ended = false;
      let failure: Error | null = null;
      // What came back: audio pieces waiting for the reader, and who waits
      const pieces: Int16Array[] = [];
      let wake: (() => void) | null = null;
      const chunker = new TextChunker();
      const upsampler = new Upsampler();
      const framer = new Framer();
      // Alignment: when each character starts, in ms from the start of the line's audio
      const chars: Array<{ at: number; ch: string }> = [];
      let audioMs = 0;

      const notify = () => {
        const w = wake;
        wake = null;
        w?.();
      };
      const send = (msg: unknown) => {
        const text = JSON.stringify(msg);
        if (open && socket.readyState === OPEN) socket.send(text);
        else queue.push(text);
      };
      const finish = (err?: Error) => {
        if (err && !failure && !closed) failure = err;
        if (!closed) {
          closed = true;
          try {
            socket.close(1000);
          } catch {
            // Already gone.
          }
        }
        notify();
      };

      // The first message opens the line: a space, and his voice settings (as tts.ts uses them)
      send({ text: " ", voice_settings: { stability: 0.45, similarity_boost: 0.8, style: 0.35, use_speaker_boost: true } });

      socket.onopen = () => {
        open = true;
        for (const msg of queue.splice(0)) socket.send(msg);
      };
      socket.onmessage = (event) => {
        let msg: { audio?: unknown; isFinal?: unknown; is_final?: unknown; alignment?: unknown; error?: unknown; message?: unknown };
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        if (typeof msg.audio === "string" && msg.audio) {
          const bytes = Buffer.from(msg.audio, "base64");
          const alignment = msg.alignment as { chars?: unknown; charStartTimesMs?: unknown } | null | undefined;
          if (alignment && Array.isArray(alignment.chars) && Array.isArray(alignment.charStartTimesMs)) {
            alignment.chars.forEach((ch, i) => {
              const start = (alignment.charStartTimesMs as unknown[])[i];
              if (typeof ch === "string" && typeof start === "number") chars.push({ at: audioMs + start, ch });
            });
          }
          audioMs += bytes.length / BYTES_PER_MS;
          for (const piece of framer.push(upsampler.push(new Uint8Array(bytes.buffer, bytes.byteOffset, bytes.byteLength)))) pieces.push(piece);
          notify();
        }
        if (msg.isFinal === true || msg.is_final === true) {
          for (const piece of framer.flush()) pieces.push(piece);
          finish();
          return;
        }
        if (typeof msg.error === "string" || (typeof msg.message === "string" && msg.audio === undefined)) {
          finish(new Error(`ElevenLabs voice: ${String(msg.error ?? msg.message).slice(0, 200)}`));
        }
      };
      socket.onerror = () => finish(new Error("ElevenLabs voice connection failed"));
      socket.onclose = (event) => {
        if (!closed && !ended) finish(new Error(`ElevenLabs voice closed${event?.code ? ` (${event.code})` : ""}`));
        else finish();
      };

      async function* frames(): AsyncGenerator<Int16Array> {
        for (;;) {
          while (pieces.length) yield pieces.shift()!;
          if (failure) throw failure;
          if (closed) return;
          await new Promise<void>((resolve) => (wake = resolve));
        }
      }

      return {
        push(text) {
          if (closed || ended || !text) return;
          for (const piece of chunker.push(text)) send({ text: piece });
        },
        end() {
          if (closed || ended) return;
          ended = true;
          send({ text: chunker.flush() ?? " ", flush: true });
          send({ text: "" });
        },
        abort() {
          pieces.length = 0;
          finish();
        },
        frames: frames(),
        spokenBy(ms) {
          return chars
            .filter((c) => c.at < ms)
            .map((c) => c.ch)
            .join("");
        },
        aligned() {
          return chars.length > 0;
        },
      };
    },
  };
}
