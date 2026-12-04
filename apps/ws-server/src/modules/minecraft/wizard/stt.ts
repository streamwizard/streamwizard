import { WIZARD_HEARING } from "@repo/schemas/minecraft/wizard";

// What players say to the Wizard through their microphone, as text: ElevenLabs
// Scribe realtime over a WebSocket. One short session per utterance: it opens
// when the player starts talking, the mod's pieces stream in as they come, and
// the last one commits. Billing is per second of audio sent, so nothing but the
// utterance itself is ever sent (no open mic, no keepalive silence).

/** One utterance being transcribed. */
export interface SttSession {
  /** 16 kHz mono s16le bytes. Queued until the session has started. */
  push(pcm: Uint8Array): void;
  /** The utterance is over: commits, and resolves with what was said ("" for nothing). Rejects on an API error. */
  finish(): Promise<string>;
  /** Drops it without a transcript. */
  abort(): void;
}

export interface WizardStt {
  /**
   * `keyterms`: words to listen for (his name, the players' names); at most 50, 20 characters each. `onPartial` hears
   * what was said so far, while it is being said (each call replaces the last).
   */
  open(keyterms: string[], onPartial?: (text: string) => void): SttSession;
}

/** The little of a WebSocket we use; Bun's WebSocket fits, and tests pass a fake. */
export interface SttSocket {
  readonly readyState: number;
  send(data: string): void;
  close(code?: number, reason?: string): void;
  onopen: ((event: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event: unknown) => void) | null;
  onclose: ((event: { code?: number; reason?: string }) => void) | null;
}

export type SttConnect = (url: string, headers: Record<string, string>) => SttSocket;

/** How long finish() waits for the committed transcript. */
const COMMIT_TIMEOUT_MS = 4_000;
/** A session that never started gives up after this. */
const START_TIMEOUT_MS = 5_000;
const OPEN = 1;

const defaultConnect: SttConnect = (url, headers) => new WebSocket(url, { headers } as unknown as string[]) as unknown as SttSocket;

/** Errors after which nothing is wrong with the audio: the key, the quota, the terms. Logged loudly. */
const FATAL = new Set(["auth_error", "quota_exceeded", "unaccepted_terms"]);

export function createScribeRealtime(opts: { apiKey: string; model: string; language?: string; connect?: SttConnect }): WizardStt {
  const connect = opts.connect ?? defaultConnect;
  return {
    open(keyterms, onPartial) {
      const params = new URLSearchParams({
        model_id: opts.model,
        audio_format: `pcm_${WIZARD_HEARING.sampleRate}`,
        language_code: opts.language ?? "en",
        commit_strategy: "manual",
      });
      for (const term of keyterms.map((t) => t.trim().slice(0, 20)).filter(Boolean).slice(0, 50)) params.append("keyterms", term);
      const socket = connect(`wss://api.elevenlabs.io/v1/speech-to-text/realtime?${params}`, { "xi-api-key": opts.apiKey });

      let started = false;
      let closed = false;
      let finishing = false;
      const queue: string[] = [];
      const committed: string[] = [];
      let settle: { resolve: (text: string) => void; reject: (err: Error) => void } | null = null;
      let failure: Error | null = null;
      let timer: ReturnType<typeof setTimeout> | null = setTimeout(() => fail(new Error("speech-to-text never started")), START_TIMEOUT_MS);

      const chunk = (pcm: Uint8Array, commit: boolean) =>
        JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: Buffer.from(pcm).toString("base64"), commit, sample_rate: WIZARD_HEARING.sampleRate });

      function close(): void {
        if (timer) clearTimeout(timer);
        timer = null;
        if (closed) return;
        closed = true;
        try {
          socket.close(1000);
        } catch {
          // Already gone.
        }
      }

      function done(text: string): void {
        const waiting = settle;
        settle = null;
        close();
        waiting?.resolve(text);
      }

      function fail(err: Error): void {
        if (closed) return;
        failure ??= err;
        const waiting = settle;
        settle = null;
        close();
        waiting?.reject(err);
      }

      function sendCommit(): void {
        if (timer) clearTimeout(timer);
        timer = setTimeout(() => done(committed.join(" ").trim()), COMMIT_TIMEOUT_MS);
        socket.send(chunk(new Uint8Array(0), true));
      }

      socket.onmessage = (event) => {
        let msg: { message_type?: unknown; text?: unknown; error?: unknown };
        try {
          msg = JSON.parse(String(event.data));
        } catch {
          return;
        }
        switch (msg.message_type) {
          case "session_started":
            started = true;
            if (timer) clearTimeout(timer);
            timer = null;
            for (const piece of queue.splice(0)) socket.send(piece);
            if (finishing) sendCommit();
            return;
          case "committed_transcript":
            if (typeof msg.text === "string" && msg.text.trim()) committed.push(msg.text.trim());
            // The manual commit at the end is the last one: a model's own commit (long audio) comes before it
            if (finishing) done(committed.join(" ").trim());
            return;
          case "partial_transcript":
            if (typeof msg.text === "string" && msg.text.trim()) onPartial?.([...committed, msg.text.trim()].join(" "));
            return;
          case "committed_transcript_with_timestamps":
            return;
          case "insufficient_audio_activity":
            done(committed.join(" ").trim());
            return;
          default: {
            if (typeof msg.error !== "string" && typeof msg.message_type !== "string") return;
            const kind = String(msg.message_type ?? "error");
            if (kind === "warning") return;
            const detail = typeof msg.error === "string" ? msg.error.slice(0, 200) : "";
            fail(new Error(`${FATAL.has(kind) ? "ElevenLabs refused speech-to-text" : "speech-to-text failed"}: ${kind}${detail ? ` (${detail})` : ""}`));
          }
        }
      };
      socket.onerror = () => fail(new Error("speech-to-text connection failed"));
      socket.onclose = (event) => {
        // Closed by them before we were done: whoever waits hears why
        if (!closed) fail(new Error(`speech-to-text closed${event?.code ? ` (${event.code}${event.reason ? `: ${String(event.reason).slice(0, 120)}` : ""})` : ""}`));
      };

      return {
        push(pcm) {
          if (closed || finishing || !pcm.length) return;
          const piece = chunk(pcm, false);
          if (started && socket.readyState === OPEN) socket.send(piece);
          else queue.push(piece);
        },
        finish() {
          if (failure) return Promise.reject(failure);
          if (closed) return Promise.resolve(committed.join(" ").trim());
          return new Promise<string>((resolve, reject) => {
            settle = { resolve, reject };
            if (finishing) return;
            finishing = true;
            // Not started yet: session_started sends the queue, then the commit
            if (started) sendCommit();
          });
        },
        abort() {
          settle = null;
          close();
        },
      };
    },
  };
}
