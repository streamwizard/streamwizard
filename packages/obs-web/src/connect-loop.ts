// When the OBS connection dials, tries again and gives up. Kept apart from the
// hook so it can be tested with a fake socket and clock. OBS needs a while to
// boot, so a connect that never reaches it is tried again; once it has
// connected, a close means the container was stopped and nothing dials again.

export const RETRY_DELAY_MS = 3_000;
export const MAX_AUTO_RETRIES = 30; // ~90 seconds of waiting
/** How long one dial may take, from asking for its URL until OBS accepted it. */
export const DIAL_TIMEOUT_MS = 12_000;
/** A dial that got no answer took the time of this many quick ones, so the whole wait stays the same. */
const SILENT_DIAL_TRIES = (DIAL_TIMEOUT_MS + RETRY_DELAY_MS) / RETRY_DELAY_MS;

type ObsConnectionStatus = "closed" | "connecting" | "open";

export interface ConnectState {
  status: ObsConnectionStatus;
  /** OBS wasn't reachable yet; another try is on its way. */
  isAutoRetrying: boolean;
  /** Every try is used up and OBS never answered. */
  hasTimedOut: boolean;
}

export interface ConnectLoopDeps {
  /** A fresh URL with its own ticket, for one dial. */
  getUrl: () => Promise<string>;
  /** Opens a socket and says when OBS accepted it and when it closed. */
  open: (url: string, on: { connected: () => void; closed: () => void }) => { close: () => void };
  onState: (state: ConnectState) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

export interface ConnectLoop {
  /** Dials, unless a dial or a socket is already there. */
  connect: () => void;
  /** Dials with a full set of tries. */
  reconnect: () => void;
  /** Closes the connection on purpose: no more tries until the next connect. */
  disconnect: () => void;
}

export function createConnectLoop(deps: ConnectLoopDeps): ConnectLoop {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let state: ConnectState = { status: "closed", isAutoRetrying: false, hasTimedOut: false };
  let failures = 0;
  // The wait for the next try, or the limit of the dial in progress.
  let timer: unknown = null;
  let socket: { close: () => void } | null = null;
  // The dial in progress. disconnect() clears it, so a URL or a close that
  // arrives afterwards belongs to nothing and doesn't try again.
  let dial: object | null = null;

  const update = (change: Partial<ConnectState>) => {
    state = { ...state, ...change };
    deps.onState(state);
  };

  const cancelTimer = () => {
    if (timer !== null) clearTimer(timer);
    timer = null;
  };

  const failed = (tries = 1) => {
    cancelTimer();
    failures += tries;
    const again = failures < MAX_AUTO_RETRIES;
    if (again) {
      timer = setTimer(() => {
        timer = null;
        connect();
      }, RETRY_DELAY_MS);
    }
    update({ status: "closed", isAutoRetrying: again, hasTimedOut: !again });
  };

  function connect() {
    if (dial || socket) return;
    cancelTimer();
    const mine = {};
    dial = mine;
    let gaveUp = false;
    timer = setTimer(() => {
      gaveUp = true;
      dial = null;
      const silent = socket;
      socket = null;
      silent?.close();
      failed(SILENT_DIAL_TRIES);
    }, DIAL_TIMEOUT_MS);
    update({ status: "connecting" });

    deps
      .getUrl()
      .then((url) => {
        if (dial !== mine) return;
        let reached = false;
        socket = deps.open(url, {
          connected: () => {
            if (gaveUp) return;
            reached = true;
            failures = 0;
            cancelTimer();
            update({ status: "open", isAutoRetrying: false, hasTimedOut: false });
          },
          closed: () => {
            if (gaveUp) return;
            socket = null;
            const wanted = dial === mine;
            if (wanted) dial = null;
            if (reached || !wanted) update({ status: "closed", isAutoRetrying: false });
            else failed();
          },
        });
      })
      .catch(() => {
        if (dial !== mine) return;
        dial = null;
        failed();
      });
  }

  return {
    connect,
    reconnect: () => {
      failures = 0;
      update({ isAutoRetrying: false, hasTimedOut: false });
      connect();
    },
    disconnect: () => {
      cancelTimer();
      dial = null;
      // An open socket reports "closed" itself, once it is.
      if (socket) socket.close();
      else update({ status: "closed", isAutoRetrying: false });
    },
  };
}
