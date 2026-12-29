import { fetchOk, loadWithRetry } from "../../../lib/load-with-retry";
import { wsStatusFromMessage } from "./ws-store";

export type LiveFetchStatus = "loading" | "ready" | "missing_scope" | "failed";

export interface LiveFeedSpec<TBody, TFetched, TState, TFrame> {
  /**
   * Read from `/api/twitch/assets/<resource>` in the editor (dashboard
   * session) and `/api/twitch/<resource>` on the overlay (subscriber token).
   */
  resource: string;
  /** The fetched data from the JSON body. */
  parse: (body: TBody) => TFetched;
  /** The state with nothing in it. */
  empty: () => TState;
  /** Folds fetched data into an empty state. */
  seed: (empty: TState, fetched: TFetched) => TState;
  applyFrame: (prev: TState, frame: TFrame, now: number) => TState;
  /** Frames that only say something changed, without the new data: it is read again. */
  readAgainOn?: (frame: TFrame) => boolean;
  /**
   * What a read leaves of the state before it, for things Twitch no longer
   * lists but the widget still shows, like a poll whose result is up. Without
   * it the read replaces everything.
   */
  carryOver?: (prev: TState, read: TState, now: number) => TState;
  /**
   * How long until the data should be read again because an event that was due
   * may have been missed. Null while nothing is running.
   */
  recheckIn?: (state: TState, now: number) => number | null;
  /** The state once an overdue event is assumed to have happened, for when Twitch can't be asked. */
  expire?: (state: TState, now: number) => TState;
}

interface LiveFeedSource {
  isEditor: boolean;
  /** The scene's subscriber token. The overlay reads nothing without one. */
  token: string | undefined;
}

interface LiveFeedSnapshot<TState> {
  state: TState;
  status: LiveFetchStatus;
}

/**
 * Every overlay reconnects within seconds of a ws-server restart, so the read
 * that follows is spread over this window.
 */
const RECONNECT_SPREAD_MS = 5_000;

/** `readAgainOn` reads at most this often, so a busy chat stays well inside the route's rate limit. */
export const READ_AGAIN_GAP_MS = 3_000;

/**
 * A Twitch-backed widget's real data: read once (retried until it works), then
 * kept current by the scene's socket frames.
 *
 * It reads again after the socket was down, since frames sent in between are
 * gone, and when `recheckIn` says an event is overdue. A read is the truth;
 * only the frames that arrived while it was running are applied on top.
 */
export class LiveFeed<TBody, TFetched, TState, TFrame> {
  private listeners = new Set<() => void>();
  private snapshot: LiveFeedSnapshot<TState>;
  private cancelRead: (() => void) | null = null;
  private reading = false;
  private framesDuringRead: { frame: TFrame; at: number }[] = [];
  private checkTimer: ReturnType<typeof setTimeout> | undefined;
  private reconnectTimer: ReturnType<typeof setTimeout> | undefined;
  private againTimer: ReturnType<typeof setTimeout> | undefined;
  private lastReadAt = 0;
  /** Something changed while a read was running, which may have missed it. */
  private changedDuringRead = false;
  private disconnected = false;
  private startOver = false;

  constructor(
    private readonly spec: LiveFeedSpec<TBody, TFetched, TState, TFrame>,
    private readonly source: LiveFeedSource,
  ) {
    this.snapshot = { state: spec.empty(), status: "loading" };
  }

  getSnapshot = (): LiveFeedSnapshot<TState> => this.snapshot;

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** Starts reading. Returns the stop function. */
  start(): () => void {
    this.read();
    return () => {
      this.cancelRead?.();
      this.reading = false;
      clearTimeout(this.checkTimer);
      clearTimeout(this.reconnectTimer);
      clearTimeout(this.againTimer);
      this.againTimer = undefined;
    };
  }

  /** Reads again and keeps nothing: whatever Twitch doesn't list then goes. */
  reset() {
    this.startOver = true;
    this.read();
  }

  /** Every frame from the scene's room, the `ws:*` control frames included. */
  onFrame(frame: TFrame) {
    const connection = wsStatusFromMessage(frame);
    if (connection === "disconnected") this.disconnected = true;
    if (connection === "connected" && this.disconnected) {
      this.disconnected = false;
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = setTimeout(() => this.read(), Math.random() * RECONNECT_SPREAD_MS);
    }
    if (connection) return;
    if (this.spec.readAgainOn?.(frame)) {
      this.readAgain();
      return;
    }

    const now = Date.now();
    const next = this.spec.applyFrame(this.snapshot.state, frame, now);
    if (next === this.snapshot.state) return;
    if (this.reading) this.framesDuringRead.push({ frame, at: now });
    this.set(next, this.snapshot.status);
  }

  /** One read for everything that changes before it starts. A read that is running, or being retried, is left alone. */
  private readAgain() {
    if (this.reading) {
      this.changedDuringRead = true;
      return;
    }
    this.againTimer ??= setTimeout(() => this.read(), Math.max(0, this.lastReadAt + READ_AGAIN_GAP_MS - Date.now()));
  }

  private read() {
    const { isEditor, token } = this.source;
    if (!isEditor && !token) return;
    clearTimeout(this.againTimer);
    this.againTimer = undefined;
    const { resource } = this.spec;
    const url = isEditor ? `/api/twitch/assets/${resource}` : `/api/twitch/${resource}`;
    const init: RequestInit | undefined = isEditor ? undefined : { headers: { Authorization: `Bearer ${token}` } };

    this.cancelRead?.();
    this.reading = true;
    this.cancelRead = loadWithRetry(
      async () => {
        this.framesDuringRead = [];
        this.changedDuringRead = false;
        this.lastReadAt = Date.now();
        return (await (await fetchOk(url, init)).json()) as TBody & { missing_scope?: boolean };
      },
      {
        label: resource,
        onLoaded: (body) => {
          this.reading = false;
          this.onRead(body);
          if (this.changedDuringRead) this.readAgain();
        },
        onFailed: () => {
          const { status } = this.snapshot;
          this.set(this.expired(), status === "loading" ? "failed" : status);
        },
      },
    );
  }

  private onRead(body: TBody & { missing_scope?: boolean }) {
    if (body.missing_scope) {
      // Twitch won't tell, so what the socket said stands until it is overdue.
      this.set(this.expired(), "missing_scope");
      return;
    }
    const { spec } = this;
    const now = Date.now();
    const read = spec.seed(spec.empty(), spec.parse(body));
    const base = spec.carryOver && !this.startOver ? spec.carryOver(this.snapshot.state, read, now) : read;
    this.startOver = false;
    const state = this.framesDuringRead.reduce((prev, { frame, at }) => spec.applyFrame(prev, frame, at), base);
    this.set(state, "ready");
  }

  private expired(): TState {
    const { state } = this.snapshot;
    return this.spec.expire ? this.spec.expire(state, Date.now()) : state;
  }

  private set(state: TState, status: LiveFetchStatus) {
    this.snapshot = { state, status };
    clearTimeout(this.checkTimer);
    const wait = this.reading ? null : (this.spec.recheckIn?.(state, Date.now()) ?? null);
    if (wait !== null) this.checkTimer = setTimeout(() => this.read(), wait);
    for (const listener of this.listeners) listener();
  }
}
