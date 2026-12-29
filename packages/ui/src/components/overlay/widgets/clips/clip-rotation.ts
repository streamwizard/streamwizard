import { retryDelayMs } from "../../../../lib/load-with-retry";
import type { ClipDataRow } from "../../types/clips";
import { describeMediaError } from "./media-error";

/**
 * One answer to "which clip is next?". `TCursor` is the server's place in the
 * rotation, handed back with the next request.
 */
export type NextClipResult<TCursor> =
  | { status: "clip"; clip: ClipDataRow; videoUrl: string; cursor: TCursor | null }
  /** Nothing matches the widget's filters. */
  | { status: "empty" }
  /** Nothing to play right now. `cursor` moves on past clips that can't be played. */
  | { status: "failed"; cursor: TCursor | null };

/** The parts of a `<video>` element the rotation drives. */
export type ClipPlayer = Pick<
  HTMLVideoElement,
  | "src"
  | "currentSrc"
  | "currentTime"
  | "readyState"
  | "networkState"
  | "error"
  | "load"
  | "play"
  | "pause"
  | "addEventListener"
  | "removeEventListener"
>;

export interface ClipRotationView {
  /** `waiting` and `empty` have no clip to show. */
  status: "waiting" | "playing" | "empty";
  activeSlot: number;
  clip: ClipDataRow | null;
}

interface ClipRotationOptions<TCursor> {
  fetchNextClip: (cursor: TCursor | null, excludeClipIds: string[]) => Promise<NextClipResult<TCursor>>;
  /** The player in a slot; the elements are mounted for as long as the rotation runs. */
  player: (slot: number) => ClipPlayer | null;
  onView: (view: ClipRotationView) => void;
  /** Read per clip, so an edited setting applies from the next one. */
  settings: () => { random: boolean; crossfadeMs: number };
  /** The browser doesn't allow playing before the user clicked something. */
  onAutoplayBlocked?: () => void;
}

export const CLIP_SLOT_COUNT = 3;

/** How long a clip stays ineligible for a random re-draw. */
const RECENTLY_PLAYED_MS = 10 * 60 * 1000;

/** Give up waiting for `canplay` and swap anyway rather than freezing the rotation. */
const BUFFER_TIMEOUT_MS = 8000;

/** A clip still on screen this long after it should have ended is stuck. */
const OVERRUN_MS = 30_000;

/** Twitch's own limit, for a clip without a known duration. */
const MAX_CLIP_SEC = 60;

/** A clip that ended with no next one ready leaves the stream after this long. */
const STALL_HIDE_MS = 2000;

/** What a stopped rotation waits on: its players belong to the next one. */
const never = () => new Promise<never>(() => {});

/**
 * Plays clips one after another in a ring of players: one visible, one fully
 * buffered behind it, one free. Runs until stopped: a clip that won't load is
 * dropped for the next one, and a failed request is tried again with growing
 * waits. While there is nothing to play the view says so, so the widget can
 * get out of the way.
 */
export class ClipRotation<TCursor> {
  private stopped = false;
  private cursor: TCursor | null = null;
  private failures = 0;
  private activeSlot = 0;
  private recentlyPlayed = new Map<string, number>();
  private lastShownId: string | null = null;
  private view: ClipRotationView = { status: "waiting", activeSlot: 0, clip: null };
  private timers = new Set<ReturnType<typeof setTimeout>>();
  private stallTimer: ReturnType<typeof setTimeout> | undefined;
  private onFinished: (() => void) | null = null;
  private overrunTimer: ReturnType<typeof setTimeout> | undefined;
  private paused = false;

  constructor(private readonly options: ClipRotationOptions<TCursor>) {}

  /** Starts the rotation. Returns the stop function. */
  start(): () => void {
    void this.run();
    return () => {
      this.stopped = true;
      for (const timer of this.timers) clearTimeout(timer);
    };
  }

  /** Holds the clip on screen, or lets it go on. Pass false again to retry a play the browser blocked. */
  setPaused(paused: boolean) {
    this.paused = paused;
    const { status, clip } = this.view;
    if (status !== "playing" || !clip) return;
    if (paused) {
      this.clear(this.overrunTimer);
      this.options.player(this.activeSlot)?.pause();
    } else this.play(this.activeSlot, clip);
  }

  /** The player in `slot` reached the end of its clip, or broke. */
  finished(slot: number) {
    if (slot === this.activeSlot) this.onFinished?.();
  }

  private async run() {
    let next = this.fill(0);
    for (let slot = 0; !this.stopped; slot = (slot + 1) % CLIP_SLOT_COUNT) {
      let clip = await next;
      // The buffered clip can still break while it waits its turn.
      while (this.options.player(slot)?.error && !this.stopped) clip = await this.fill(slot);
      if (this.stopped) return;

      const over = this.show(slot, clip);
      this.lastShownId = clip.clipId;
      // Counts from the start too, so the next draw doesn't pick it again.
      this.recentlyPlayed.set(clip.clipId, Date.now());
      next = this.fill((slot + 1) % CLIP_SLOT_COUNT);
      await over;

      this.recentlyPlayed.set(clip.clipId, Date.now());
      this.stallTimer = this.after(STALL_HIDE_MS, () => this.setView({ status: "waiting", activeSlot: slot, clip: null }));
    }
  }

  /** Plays the slot's clip. Resolves when it is over. */
  private show(slot: number, clip: ClipDataRow): Promise<void> {
    this.clear(this.stallTimer);
    const outgoing = this.view.status === "playing" ? this.options.player(this.activeSlot) : null;
    this.activeSlot = slot;
    const over = new Promise<void>((resolve) => {
      this.onFinished = resolve;
    });

    const player = this.options.player(slot);
    if (player) player.currentTime = 0;
    this.clear(this.overrunTimer);
    if (!this.paused) this.play(slot, clip);
    this.setView({ status: "playing", activeSlot: slot, clip });

    // Let the crossfade finish before stopping the clip that just left.
    if (outgoing && outgoing !== player) this.after(this.options.settings().crossfadeMs, () => outgoing.pause());
    return over;
  }

  private play(slot: number, clip: ClipDataRow) {
    this.clear(this.overrunTimer);
    this.overrunTimer = this.after((clip.durationSec ?? MAX_CLIP_SEC) * 1000 + OVERRUN_MS, () => this.finished(slot));
    const player = this.options.player(slot);
    player?.play().catch((error) => {
      console.warn(`[clips] slot ${slot} play rejected`, error);
      if (error instanceof DOMException && error.name === "NotAllowedError") this.options.onAutoplayBlocked?.();
      // A broken video fires no event of its own once play() has rejected.
      if (player.error) this.finished(slot);
    });
  }

  /** Loads and buffers the next playable clip into `slot`, for as many tries as it takes. */
  private async fill(slot: number): Promise<ClipDataRow> {
    for (;;) {
      const next = await this.requestClip();
      if (this.stopped) return never();
      if (next.status === "clip") {
        if (await this.buffer(slot, next.videoUrl)) {
          this.failures = 0;
          return next.clip;
        }
        // Keeps a random draw from picking the broken clip again.
        this.recentlyPlayed.set(next.clip.clipId, Date.now());
      } else if (this.view.status !== "playing") {
        this.setView({ ...this.view, status: next.status === "empty" ? "empty" : "waiting" });
      }
      this.failures += 1;
      if (this.stopped) return never();
      await new Promise<void>((resolve) => this.after(retryDelayMs(this.failures), resolve));
    }
  }

  private async requestClip(): Promise<NextClipResult<TCursor>> {
    try {
      const next = await this.options.fetchNextClip(this.cursor, this.excludedClipIds());
      if (next.status !== "empty") this.cursor = next.cursor;
      return next;
    } catch (error) {
      if (this.failures === 0) console.warn("[clips] request for the next clip failed", error);
      return { status: "failed", cursor: this.cursor };
    }
  }

  /** True once the slot's player can play the clip, or is still loading after a long wait. */
  private async buffer(slot: number, videoUrl: string): Promise<boolean> {
    const player = this.options.player(slot);
    if (!player) return false;
    player.src = videoUrl;
    player.load();
    if (player.readyState < 3) {
      await new Promise<void>((resolve) => {
        const done = () => {
          player.removeEventListener("canplay", done);
          player.removeEventListener("error", done);
          this.clear(timeout);
          resolve();
        };
        const timeout = this.after(BUFFER_TIMEOUT_MS, done);
        player.addEventListener("canplay", done);
        player.addEventListener("error", done);
      });
    }
    if (!player.error) return true;
    console.debug(`[clips] slot ${slot}: clip didn't load, taking the next one`, describeMediaError(player));
    return false;
  }

  /** The clip on screen, or the last one that was, comes last: it is the last to come back when every clip has played. */
  private excludedClipIds(): string[] {
    if (!this.options.settings().random) return [];
    const now = Date.now();
    for (const [clipId, playedAt] of this.recentlyPlayed) {
      if (now - playedAt > RECENTLY_PLAYED_MS) this.recentlyPlayed.delete(clipId);
    }
    const ids = [...this.recentlyPlayed.keys()].filter((clipId) => clipId !== this.lastShownId);
    return this.lastShownId === null ? ids : [...ids, this.lastShownId];
  }

  private setView(view: ClipRotationView) {
    if (this.stopped) return;
    this.view = view;
    this.options.onView(view);
  }

  private after(ms: number, run: () => void) {
    const timer = setTimeout(() => {
      this.timers.delete(timer);
      run();
    }, ms);
    this.timers.add(timer);
    return timer;
  }

  private clear(timer: ReturnType<typeof setTimeout> | undefined) {
    if (timer === undefined) return;
    clearTimeout(timer);
    this.timers.delete(timer);
  }
}
