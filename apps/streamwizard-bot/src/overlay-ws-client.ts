import { reportError } from "@repo/sentry";
import { createReportThrottle } from "@repo/sentry/throttle";
import type { BotBroadcastMessage } from "@repo/types/overlay-ws";
import { ServiceSocket, type AuthHeaderProvider, type ServiceSocketOptions } from "@repo/ws-client/service-socket";

const NAME = "overlay-ws-client";
const MINUTE = 60_000;

/** Longer than a ws-server restart. Down past this, someone has to look. */
const REPORT_AFTER_MS = MINUTE;

/**
 * The bot's connection to ws-server. A push while it is down is dropped, not
 * queued: an alert that shows up late is worse than none. So the drops are
 * counted, and a connection that stays down is reported.
 */
export class OverlayWsClient {
  private socket: ServiceSocket | null = null;
  private downSince: number | null = null;
  private lostPushes = 0;
  private readonly allowReport = createReportThrottle({ intervalMs: 60 * MINUTE });
  private readonly allowLossLog = createReportThrottle({ intervalMs: MINUTE });

  constructor(private readonly createSocket?: ServiceSocketOptions["createSocket"]) {}

  /** `authHeader` runs on every (re)connect: a fresh service token, or
   *  null when this service has no signing key. */
  connect(url: string, authHeader: AuthHeaderProvider): void {
    this.socket = new ServiceSocket({
      url,
      query: { role: "bot" },
      authHeader,
      name: NAME,
      noCredentialMessage: "no ws-server credential; overlay pushes are off",
      onOpen: () => this.handleOpen(),
      onReconnect: () => this.handleDown(),
      createSocket: this.createSocket,
    });
    this.socket.connect();
  }

  send(message: BotBroadcastMessage): void {
    if (this.socket?.send(message) === false) this.lostPushes++;
  }

  disconnect(): void {
    this.socket?.disconnect();
  }

  private handleOpen(): void {
    this.downSince = null;
    if (this.lostPushes === 0 || !this.allowLossLog("lost")) return;
    console.warn(`[${NAME}] reconnected; overlay pushes lost: ${this.lostPushes}`);
    this.lostPushes = 0;
  }

  /** Runs on every failed attempt, so at least every 30 seconds while down. */
  private handleDown(): void {
    this.downSince ??= Date.now();
    const downForMs = Date.now() - this.downSince;
    if (downForMs < REPORT_AFTER_MS || !this.allowReport("down")) return;
    reportError(new Error("The bot has no connection to ws-server"), "overlay-ws.disconnected", {
      downForSeconds: Math.round(downForMs / 1000),
      lostPushes: this.lostPushes,
    });
  }
}

export const overlayWsClient = new OverlayWsClient();
