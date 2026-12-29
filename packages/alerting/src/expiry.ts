const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;

export interface Expiry {
  hostname: string;
  /** Zero or less once expired. */
  daysRemaining: number;
}

export const daysUntil = (expiresAt: number, now: number): number => (expiresAt - now) / DAY_MS;

/** An expired certificate fails the handshake, so its end date can't be read. */
const isExpiredError = (err: unknown): boolean =>
  err instanceof Error && "code" in err && err.code === "CERT_HAS_EXPIRED";

/**
 * How long something of each hostname is still valid: its certificate, or the
 * registration of the domain. When a read fails the last known date counts, so
 * an alert about it stays open, and the next read is an hour later. Whether the
 * host answers at all is the probe rule's job. A hostname that was never read
 * is left out.
 */
export function createExpiryCheck(opts: {
  hostnames: readonly string[];
  /** When it ends, in ms. Throws when it can't be read. */
  readExpiry: (hostname: string) => Promise<number>;
  /** How long a date that was read is good for. Default: an hour. */
  refreshMs?: number;
}): (now: Date) => Promise<Expiry[]> {
  const expiresAt = new Map<string, number>();
  const nextReadAt = new Map<string, number>();

  return async (now) => {
    const at = now.getTime();
    const read = async (hostname: string) => {
      nextReadAt.set(hostname, at + HOUR_MS);
      try {
        expiresAt.set(hostname, await opts.readExpiry(hostname));
        nextReadAt.set(hostname, at + (opts.refreshMs ?? HOUR_MS));
      } catch (err) {
        if (isExpiredError(err)) expiresAt.set(hostname, Math.min(expiresAt.get(hostname) ?? Infinity, at));
        else console.warn(`[alerting] couldn't read when ${hostname} expires:`, err instanceof Error ? err.message : err);
      }
    };
    await Promise.all(opts.hostnames.filter((hostname) => at >= (nextReadAt.get(hostname) ?? 0)).map(read));
    return opts.hostnames.flatMap((hostname) => {
      const end = expiresAt.get(hostname);
      return end === undefined ? [] : [{ hostname, daysRemaining: daysUntil(end, at) }];
    });
  };
}
