import type { Ticket } from "@/services/auth/ws-tickets";

// The Selkies viewer page runs on this node, not in the panel, so it can't
// mint a fresh ws-ticket for each WebSocket the way the panel's own pages do.
// Instead the panel puts one ticket in the page's URL fragment (#token=...),
// which the Selkies client sends on every API call (Authorization: Bearer)
// and every WebSocket handshake (Sec-WebSocket-Protocol: selkies.token.<b64>).
//
// The first request that presents it spends the ticket and opens a viewer
// session under the same token. The session lives while a WebSocket is open,
// plus RECONNECT_GRACE_MS after the last one closes, so a network blip or a
// Selkies reconnect gets back in; after that the token is dead and the user
// reopens the viewer from the panel. There is no cookie, and the proxy checks
// instance ownership again on every WebSocket connect, so revoked access ends
// with the socket, as it did with noVNC. A socket ends at SESSION_MAX_MS at
// the latest.

export const RECONNECT_GRACE_MS = 2 * 60_000;
// Hard cap, open sockets included, so a viewer left open for days still has to
// come back through the panel eventually.
export const SESSION_MAX_MS = 12 * 60 * 60_000;
const SWEEP_INTERVAL_MS = 60_000;

export interface ViewerSession {
  ticket: Ticket;
  containerName: string;
  createdAt: number;
  /** Closes each open socket of this session. */
  openSockets: Set<() => void>;
  /** When the last socket closed (or the session started, before any socket). */
  idleSince: number;
}

export class ViewerSessions {
  private readonly sessions = new Map<string, ViewerSession>();
  private readonly sweepTimer: ReturnType<typeof setInterval>;

  constructor(private readonly now: () => number = Date.now) {
    this.sweepTimer = setInterval(() => this.sweep(), SWEEP_INTERVAL_MS);
    this.sweepTimer.unref?.();
  }

  /** Opens a session for a ticket the caller has just spent and authorized. */
  start(token: string, ticket: Ticket, containerName: string): ViewerSession {
    const at = this.now();
    const session: ViewerSession = { ticket, containerName, createdAt: at, openSockets: new Set(), idleSince: at };
    this.sessions.set(token, session);
    return session;
  }

  /** The live session for this token and instance, or null. */
  get(token: string, instanceId: string): ViewerSession | null {
    const session = this.sessions.get(token);
    if (!session) return null;
    if (!this.isLive(session)) {
      this.end(token);
      return null;
    }
    return session.ticket.instanceId === instanceId ? session : null;
  }

  /** Ends a session and its open sockets at once, e.g. when the ownership re-check fails. */
  end(token: string): void {
    const session = this.sessions.get(token);
    this.sessions.delete(token);
    for (const close of session?.openSockets ?? []) close();
  }

  /** `close` is called when the session ends while the socket is open. */
  socketOpened(session: ViewerSession, close: () => void): void {
    session.openSockets.add(close);
  }

  /** `close`: the same function socketOpened got. */
  socketClosed(session: ViewerSession, close: () => void): void {
    if (session.openSockets.delete(close) && session.openSockets.size === 0) session.idleSince = this.now();
  }

  sweep(): void {
    for (const [token, session] of this.sessions) {
      if (!this.isLive(session)) this.end(token);
    }
  }

  get size(): number {
    return this.sessions.size;
  }

  dispose(): void {
    clearInterval(this.sweepTimer);
  }

  private isLive(session: ViewerSession): boolean {
    const at = this.now();
    if (at - session.createdAt > SESSION_MAX_MS) return false;
    return session.openSockets.size > 0 || at - session.idleSince <= RECONNECT_GRACE_MS;
  }
}
