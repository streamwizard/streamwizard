# @repo/ttl-cache

A bounded, per-process TTL cache with read-through and stampede protection. One class, no
dependencies.

```ts
import { TtlCache } from "@repo/ttl-cache";

const roles = new TtlCache<string[]>({ ttlMs: 5 * 60_000 });

// Read-through: N concurrent callers on a cold key run the loader once. A throwing
// loader is not cached, so the next caller retries.
const ids = await roles.fetch(`${guildId}:${command}`, () => loadRoles(guildId, command));

roles.delete(key);                                   // one entry
roles.deleteWhere((key) => key.startsWith(guildId)); // a prefix
roles.clear();                                       // everything
```

- `delete`, `deleteWhere` and `clear` are for a value that changed: a load that is running then isn't
  kept, and the next `fetch` loads again.
- Expiry is lazy (checked on read), so there is no timer to leak.
- `null` is a cached negative result (its own `negativeTtlMs`); `undefined` from `get()` means
  "not cached".
- Eviction is oldest-insertion-first at `maxEntries` (default 5000).
- Values that differ a lot in size (files, stylesheets) also get a limit in bytes:
  `bytes: { max: 35 * 1024 * 1024, of: (file) => file.byteLength }`. Keys count too, and a value
  bigger than `max` is not kept.
- `set(key, value, { ttlMs })` or `{ expiresAt }` overrides the TTL for one entry.
- `now` is injectable for tests.

`createWindowLimit` (`/window-limit`) is a request limit per key: `over(key)` counts the call and is
true once the key is past its limit. `MissLimiter` (`/miss-limiter`) counts only failed lookups.

Many apps and packages use it, for example rest-api (node API keys), twitch-assets (asset memory
layer) and the Discord bot (permissions, activity settings, ticket lookups, log routing).
