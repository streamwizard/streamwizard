import { createHash } from "node:crypto";
import { ALLOWED_EVENT_SUBSCRIPTIONS, TOKEN_ALLOWED_REQUESTS } from "@/services/obs/obs-command";

// Frame rules for the scoped obs-websocket proxy (SWIRL-431, /obs/instances/:id/ws).
// The phone app speaks obs-websocket v5 JSON straight to OBS through OIM, but
// OIM logs in for it (the client never sees the OBS password) and only lets
// the requests in TOKEN_ALLOWED_REQUESTS through. Pure functions, no sockets.

// Caps that keep one client from making OIM parse or buffer much: a scene
// list/switch frame is a few hundred bytes, and a client sends at most an
// Identify and a request or two before upstream opens.
export const MAX_CLIENT_FRAME_BYTES = 64 * 1024;
export const MAX_QUEUED_FRAMES = 16;

export interface ObsAuthChallenge {
  challenge: string;
  salt: string;
}

export type ClientFrameResult =
  | { forward: string; request?: string }
  | { reply: string }
  | { close: number };

const sha256b64 = (s: string) => createHash("sha256").update(s).digest("base64");

/** obs-websocket v5 auth string: base64(sha256(base64(sha256(password + salt)) + challenge)). */
export function obsAuthString(password: string, auth: ObsAuthChallenge): string {
  return sha256b64(sha256b64(password + auth.salt) + auth.challenge);
}

/**
 * Upstream Hello (op 0): strips d.authentication so the client goes straight
 * to an unauthenticated Identify, and returns the challenge for this connection.
 * Returns null when the frame is not a Hello.
 */
export function scopeHello(frame: unknown): { frame: string; auth: ObsAuthChallenge | null } | null {
  if (typeof frame !== "string") return null;
  let msg: { op?: unknown; d?: { authentication?: ObsAuthChallenge } };
  try {
    msg = JSON.parse(frame);
  } catch {
    return null;
  }
  if (msg?.op !== 0 || typeof msg.d !== "object" || msg.d === null) return null;
  const { authentication, ...d } = msg.d;
  return { frame: JSON.stringify({ ...msg, d }), auth: authentication ?? null };
}

/**
 * One client frame. `hello` is what scopeHello returned for this connection,
 * null while no Hello has arrived. Identify (op 1) gets OIM's auth string and
 * the allowed event mask, Request (op 6) passes only when allowlisted; both are
 * re-serialised so OBS sees exactly what was checked. Anything else, or an
 * Identify/Request before the Hello, closes the client socket.
 */
export function scopeClientFrame(
  frame: unknown,
  password: string,
  hello: { auth: ObsAuthChallenge | null } | null,
): ClientFrameResult {
  if (typeof frame !== "string" || Buffer.byteLength(frame) > MAX_CLIENT_FRAME_BYTES) return { close: 4400 };
  let msg: { op?: unknown; d?: Record<string, unknown> };
  try {
    msg = JSON.parse(frame);
  } catch {
    return { close: 4400 };
  }
  if (typeof msg !== "object" || msg === null) return { close: 4400 };
  const d = typeof msg.d === "object" && msg.d !== null ? msg.d : {};
  if ((msg.op === 1 || msg.op === 6) && !hello) return { close: 4403 };

  if (msg.op === 1) {
    const subs = typeof d.eventSubscriptions === "number" ? d.eventSubscriptions : ALLOWED_EVENT_SUBSCRIPTIONS;
    const identify: Record<string, unknown> = { ...d, eventSubscriptions: subs & ALLOWED_EVENT_SUBSCRIPTIONS };
    if (hello!.auth) identify.authentication = obsAuthString(password, hello!.auth);
    return { forward: JSON.stringify({ ...msg, d: identify }) };
  }
  if (msg.op === 6) {
    const requestType = d.requestType;
    if (typeof requestType === "string" && TOKEN_ALLOWED_REQUESTS.has(requestType)) {
      return { forward: JSON.stringify(msg), request: requestType };
    }
    return {
      reply: JSON.stringify({
        op: 7,
        d: {
          requestType,
          requestId: d.requestId,
          requestStatus: { result: false, code: 204, comment: "request not allowed" },
        },
      }),
    };
  }
  return { close: 4403 };
}
