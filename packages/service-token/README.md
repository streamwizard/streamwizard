# @repo/service-token

Short-lived tokens our own services use to prove who they are to each other. A token works for 60 seconds, for one kind of action and in one environment.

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

## A token for one server or one viewer

Tokens with the scope `discord-servers` or `discord-viewers` name what they are for (`guild` or `viewer`), and they work for nothing else. The sender passes the claim, the receiver passes what its request is about:

```ts
await serviceAuthHeader("discord-servers", { guild: guildId });
await auth.authorize(header, "discord-servers", guildId);
```

## Settings

| Variable | What it is |
|---|---|
| `WS_SERVICE_SIGNING_JWK` | The private key of this service (secret). A different value in each service |
| `APP_ENV` or `NODE_ENV` | `staging` or `production` goes into every token, and a service there refuses a token of the other. `APP_ENV` wins |

Put `serviceSigningJwkEnv(process.env.APP_ENV || process.env.NODE_ENV)` in the env schema of a service that sends. In production it then doesn't start without the key; a web app starts, but answers 500 to everything, its health check too. On staging and on your own machine it does start, and [`@repo/ws-client`](../ws-client) logs an error every ten minutes and reports it to Sentry once.

Give every receiver the public halves first, then each service its private key. A receiver that doesn't know a `svc` in the list doesn't start, so make the keys with the script from the branch that runs there.

## Who uses it

Every service that calls `ws-server`, the `/internal` routes of `rest-api` or the API of `discord-bot`.
