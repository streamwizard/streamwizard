# @repo/service-token

Short-lived tokens our own services use to prove who they are to each other. A token works for 60 seconds and for one kind of action.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/service-token` | Make and check tokens, and `createServiceAuth` for the side that receives them |
| `@repo/service-token/signing-jwk` | Checks the private key of a service |
| `@repo/service-token/jwks` | Checks the list of public keys |
| `@repo/service-token/bearer` | Reads the token from a request header |

## Make keys

```bash
bun packages/service-token/scripts/generate-keys.ts <folder>
```

Every service has its own key. Use new keys for every environment. Which service may do what is in `src/policy.ts`.

## Settings

| Variable | What it is |
|---|---|
| `WS_SERVICE_SIGNING_JWK` | The private key of this service (secret) |

## Who uses it

Every service that calls `ws-server`, the `/internal` routes of `rest-api` or the API of `discord-bot`.
