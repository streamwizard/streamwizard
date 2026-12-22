# @repo/ws-client

How our servers talk to [`ws-server`](../../apps/ws-server). Not for browsers.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/ws-client` | One-off calls: `broadcastToUser`, `revokeUserSockets`, `registerIngestSession`, `endIngestSessionOnWs`, `revokeIngestNodeSockets` |
| `@repo/ws-client/service-socket` | `ServiceSocket`: a connection that stays open and reconnects by itself |

## Settings

It reads no settings itself. Calls are signed with [`@repo/service-token`](../service-token), which reads `WS_SERVICE_SIGNING_JWK`.

## Who uses it

`rest-api`, `streamwizard-bot`, `web-admin`, `web-streamwizard` and `web-overlay`.
