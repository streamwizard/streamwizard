// The socket behind the auto switcher status and the container lifecycle
// events, reconnecting after a drop with backoff (1, 2, 4, 8, then every 10 s)
// and a fresh token per dial. Kept apart from the hooks so the loop can be
// tested with a fake socket and clock.

export const RETRY_DELAYS_MS = [1_000, 2_000, 4_000, 8_000, 10_000];

/** The part of a browser WebSocket the loop uses. */
export interface SocketLike {
  onopen: ((event: Event) => void) | null;
  onmessage: ((event: MessageEvent) => void) | null;
  onclose: ((event: CloseEvent) => void) | null;
  onerror: ((event: Event) => void) | null;
  close: () => void;
}

export interface StatusSocketDeps {
  /** A fresh access token, or null when signed out. */
  getToken: () => Promise<string | null>;
  open: (token: string) => SocketLike;
  onMessage: (data: string) => void;
  onConnected: (connected: boolean) => void;
  setTimer?: (fn: () => void, ms: number) => unknown;
  clearTimer?: (id: unknown) => void;
}

/** Starts the loop; the returned function stops it and leaves no timer or socket behind. */
export function connectStatusSocket(deps: StatusSocketDeps): () => void {
  const setTimer = deps.setTimer ?? ((fn, ms) => setTimeout(fn, ms));
  const clearTimer = deps.clearTimer ?? ((id) => clearTimeout(id as ReturnType<typeof setTimeout>));
  let stopped = false;
  let attempt = 0;
  let timer: unknown = null;
  let socket: SocketLike | null = null;

  const retry = () => {
    if (stopped) return;
    timer = setTimer(dial, RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)]!);
    attempt++;
  };

  async function dial() {
    timer = null;
    let token: string | null = null;
    try {
      token = await deps.getToken();
    } catch {
      // treated as no token: try again later
    }
    if (stopped) return;
    if (!token) return retry();
    const ws = deps.open(token);
    socket = ws;
    ws.onopen = () => {
      if (!stopped) deps.onConnected(true);
    };
    ws.onmessage = (event) => {
      // A message proves the connection works; an open that closes at once does not.
      attempt = 0;
      if (typeof event.data === "string") deps.onMessage(event.data);
    };
    ws.onclose = () => {
      if (socket !== ws) return;
      socket = null;
      if (stopped) return;
      deps.onConnected(false);
      retry();
    };
    ws.onerror = () => ws.close();
  }

  void dial();
  return () => {
    stopped = true;
    if (timer !== null) clearTimer(timer);
    timer = null;
    socket?.close();
    socket = null;
  };
}
