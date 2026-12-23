const REFRESH_INTERVAL_MS = 60 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export interface SslExpiry {
  hostname: string;
  /** Zero or less once expired. */
  daysRemaining: number;
}

export const daysUntil = (expiresAt: number, now: number): number => (expiresAt - now) / DAY_MS;

/** An expired certificate fails the handshake, so its end date can't be read. */
const isExpiredError = (err: unknown): boolean =>
  err instanceof Error && "code" in err && err.code === "CERT_HAS_EXPIRED";

/**
 * How long the certificate of each hostname is still valid, read at most
 * hourly. When a read fails the last known certificate counts, so an alert
 * about it stays open. Whether the host answers at all is the probe rule's
 * job. A host whose certificate was never read is left out.
 */
export function createSslExpiryCheck(opts: {
  hostnames: readonly string[];
  /** The end of the certificate's validity, in ms. Throws when it can't be read. */
  readExpiry: (hostname: string) => Promise<number>;
}): (now: Date) => Promise<SslExpiry[]> {
  const expiresAt = new Map<string, number>();
  let lastReadAt = 0;

  return async (now) => {
    if (now.getTime() - lastReadAt >= REFRESH_INTERVAL_MS) {
      lastReadAt = now.getTime();
      const results = await Promise.allSettled(opts.hostnames.map(opts.readExpiry));
      results.forEach((result, i) => {
        const hostname = opts.hostnames[i]!;
        if (result.status === "fulfilled") expiresAt.set(hostname, result.value);
        else if (isExpiredError(result.reason)) {
          expiresAt.set(hostname, Math.min(expiresAt.get(hostname) ?? Infinity, now.getTime()));
        }
      });
    }
    return [...expiresAt].map(([hostname, end]) => ({ hostname, daysRemaining: daysUntil(end, now.getTime()) }));
  };
}
