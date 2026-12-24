# @repo/client-address

The address a request came from, for rate limits and lockouts.

```ts
import { clientAddress } from "@repo/client-address";

const address = clientAddress(req.headers, server.requestIP(req)?.address);
```

A Next.js app doesn't get the socket's address. There, use `nextClientAddress(await headers())`.

- It starts at the socket. When that is our own proxy, it goes one step back, to the address the proxy
  was connected from.
- `CF-Connecting-IP` counts only when that step is Cloudflare or a machine on our own network.
- Without a proxy (local development, calls between containers) it is the socket's address.

Cloudflare's address ranges are in `src/cloudflare-ranges.ts`. They hardly ever change. When Cloudflare
adds one, add it there: until then every visitor behind that range counts as one address.

It reads no settings (env variables). Used by rest-api, ws-server, web-overlay, web-streamwizard and `@repo/fonts`.
