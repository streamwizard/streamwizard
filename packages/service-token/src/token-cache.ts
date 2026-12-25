// Uses a token for more than one call. Only for tokens that Infisical KMS signs:
// otherwise every push to an overlay would be a request to Infisical first.

/** Tokens younger than this are used again. */
const REUSE_MS = 30_000;
/** When no new one can be made, the last one is good until here. Tokens live 60 seconds. */
const USABLE_MS = 50_000;
const MAX_ENTRIES = 500;

type Entry = { token: string | null; madeAt: number; pending: Promise<string> | null };

export interface TokenCache {
  get(name: string, make: () => Promise<string>): Promise<string>;
}

export function createTokenCache(now: () => number = Date.now): TokenCache {
  const entries = new Map<string, Entry>();
  const age = (entry: Entry) => now() - entry.madeAt;

  function entryFor(name: string): Entry {
    const known = entries.get(name);
    if (known) return known;
    if (entries.size >= MAX_ENTRIES) {
      for (const [key, entry] of entries) if (!entry.pending && age(entry) > USABLE_MS) entries.delete(key);
    }
    const entry: Entry = { token: null, madeAt: 0, pending: null };
    entries.set(name, entry);
    return entry;
  }

  return {
    async get(name, make) {
      const entry = entryFor(name);
      if (entry.token && age(entry) < REUSE_MS) return entry.token;
      // Calls at the same moment share one new token.
      entry.pending ??= (async () => {
        const madeAt = now();
        try {
          entry.token = await make();
          entry.madeAt = madeAt;
          return entry.token;
        } finally {
          entry.pending = null;
        }
      })();
      try {
        return await entry.pending;
      } catch (error) {
        if (entry.token && age(entry) < USABLE_MS) return entry.token;
        entries.delete(name);
        throw error;
      }
    },
  };
}
