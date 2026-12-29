# @repo/service-token

Short-lived tokens our own services use to prove who they are to each other. A token works for 60 seconds, for one kind of action and in one environment.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/service-token` | Make and check tokens, and `createServiceAuth` for the side that receives them |
| `@repo/service-token/signing-jwk` | Checks the private key of a service |
| `@repo/service-token/jwks` | Checks the list of public keys |
| `@repo/service-token/bearer` | Reads the token from a request header |
| `@repo/service-token/kms` | Signs with a key that stays in Infisical KMS |
| `@repo/service-token/kms-env` | The KMS settings for an app's env schema |
| `@repo/service-token/public-keys` | Reads `SERVICE_PUBLIC_KEYS` and joins it with the older key lists |

## Make keys

```bash
bun packages/service-token/scripts/generate-keys.ts <folder>
```

Every service has its own key. Use new keys for every environment. Which service may do what is in `src/policy.ts`.

## The key in Infisical KMS

This takes the place of the JSON keys. The private key stays in Infisical, which signs for the app. The app gets these settings:

| Variable | What it is |
|---|---|
| `INFISICAL_KMS_URL` | The address of our Infisical. The same for every app |
| `KMS_KEY_ID` | `<service>.<key id>`, for example `web-admin.3f2a91c4-...` |
| `KMS_CLIENT_ID` | The login that may use the keys. The same for every app in an environment |
| `KMS_CLIENT_SECRET` | Secret. Belongs to that login |

An app that receives calls needs one line, the same everywhere and not secret:

| Variable | What it is |
|---|---|
| `SERVICE_PUBLIC_KEYS` | `<service>.<public key>`, with commas in between. Counts together with the older `WS_SERVICE_JWKS`, `REST_API_SERVICE_JWKS`, `DISCORD_BOT_SERVICE_JWKS` and `NODE_TOKEN_PUBLIC_JWKS` |

**An old JSON key wins for as long as it is set.** To change an app over:

1. In Infisical, open the KMS project of the environment (`signing-dev` for dev) and add a key with the app's name: "Sign and verify", `ED25519`, "Allow export" off.
2. Only for a new environment: make that project, and in it a machine identity with the role Cryptographic Operator. Set its access tokens to 1 hour and make a client secret. Put the login in the folder `/kms`.
3. Put `KMS_KEY_ID` in the app's folder and import `/kms` there. `scripts/kms-public-key.ts` prints the app's entry for `SERVICE_PUBLIC_KEYS`.
4. Restart the receivers, so they know the new public key. OBS nodes get it from rest-api within a few minutes.
5. Delete `WS_SERVICE_SIGNING_JWK` and `NODE_TOKEN_SIGNING_JWK` from the app, and restart it. To go back, set them again.

`@repo/node-token` signs with the same key and login.

**One login can use every key in its project.** So an app that is broken into can sign as any other app of that environment, though it can't take a key out. To close that, give each app its own project and login, or a role per key, which needs an Infisical license. Only the settings change then, not the code. Never share a project between environments.

**The app then needs Infisical all the time.** It uses a service token for 30 seconds, and for 50 when Infisical doesn't answer. After that its calls fail until Infisical is back. Tokens for a browser or a node are never used twice, so those fail at once. The auto switcher also needs Infisical to start.

## A token for one server or one viewer

Tokens with the scope `discord-servers` or `discord-viewers` name what they are for (`guild` or `viewer`), and they work for nothing else. The sender passes the claim, the receiver passes what its request is about:

```ts
await serviceAuthHeader("discord-servers", { guild: guildId });
await auth.authorize(header, "discord-servers", guildId);
```

## Settings

With the key as JSON (for Infisical KMS see [the settings above](#the-key-in-infisical-kms)):

| Variable | What it is |
|---|---|
| `WS_SERVICE_SIGNING_JWK` | The private key of this service (secret). A different value in each service |
| `APP_ENV` or `NODE_ENV` | `staging` or `production` goes into every token, and a service there refuses a token of the other. `APP_ENV` wins |

Put `serviceSigningJwkEnv(process.env.APP_ENV || process.env.NODE_ENV)` in the env schema of a service that sends. In production it then doesn't start without the key; a web app starts, but answers 500 to everything, its health check too. On staging and on your own machine it does start, and [`@repo/ws-client`](../ws-client) logs an error every ten minutes and reports it to Sentry once.

Give every receiver the public halves first, then each service its private key. A receiver that doesn't know a `svc` in the list doesn't start, so make the keys with the script from the branch that runs there.

## Who uses it

Every service that calls `ws-server`, the `/internal` routes of `rest-api` or the API of `discord-bot`.
