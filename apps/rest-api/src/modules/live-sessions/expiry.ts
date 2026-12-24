/** The version of the live protocol (crates/protocol) that a new session speaks, the phone's and the OBS plugin's. */
export const LIVE_PROTOCOL_VERSION = 1;

/** How every answer about a session says when it ends. */
export interface LiveSessionExpiry {
  /** RFC 3339, in UTC. */
  expires_at: string;
  /** Whole seconds from now, for a phone or an OBS whose clock is off. */
  expires_in: number;
}

/**
 * The expiry of a session that lasts `lifetimeS` from its opening or renewal.
 * `expires_in` never goes above that, also when the database's clock is ahead
 * of ours: the OBS plugin refuses an answer over a day (crates/plugin-auth).
 */
export function sessionExpiry(expiresAt: string, lifetimeS: number, now = Date.now()): LiveSessionExpiry {
  const at = new Date(expiresAt);
  const secondsLeft = Math.floor((at.getTime() - now) / 1000);
  return { expires_at: at.toISOString(), expires_in: Math.min(lifetimeS, Math.max(0, secondsLeft)) };
}
