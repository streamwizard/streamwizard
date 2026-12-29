# Changing over to the new auto switcher

The auto switcher is a Rust service now (`crates/switcher`). It replaces the
TypeScript app that lived in `apps/obs-auto-switcher`. This is the list to
follow once per environment: staging first, then production. How the service
works is in [§17 of the live design](./live/architecture/17-auto-switcher.md).

Two rules:

- **Only one switcher may act.** Two of them switch the same scenes. A second
  one is fine only in test mode.
- **It starts in test mode.** Without `SWITCHER_DRY_RUN=0` it decides, logs
  what it would do, and switches nothing.

## Before you start

- [ ] Deploy the database migrations, rest-api and ws-server first. The new
      switcher does all its work through them.
- [ ] Pick a quiet moment. Between stopping the old one and turning off test
      mode, nobody's scenes are switched.

## 1. Point the app at the new image

In Dokploy, keep the same app, so its name, alerts and graphs stay. Change:

| Tab | Field | Value |
| --- | --- | --- |
| Git / Provider | **Build Path** | `/` |
| Build | **Docker Context Path** | `.` |
| Build | **Docker File** | `infra/docker/switcher/Dockerfile` |

Don't deploy yet.

## 2. Set the environment

The new image doesn't use Doppler. Its settings go in the app's own
environment:

| Variable | Value |
| --- | --- |
| `WS_SERVER_URL` | The base address of ws-server, with `ws://` or `wss://` |
| `REST_API_URL` | The base address of rest-api |
| `WS_SERVICE_SIGNING_JWK` | The new signing key, from below. Secret |
| `NODE_ENV` | `staging` or `production`. It goes into every token |
| `SWITCHER_DRY_RUN` | `1` for now |
| `SWITCHER_HEALTH_LISTEN` | `0.0.0.0:8080`, so the alerts can read `/health`. Without it, it only listens inside the container |

In place of `WS_SERVICE_SIGNING_JWK` the switcher can sign with a key in
Infisical KMS: `INFISICAL_KMS_URL`, `KMS_KEY_ID`, `KMS_CLIENT_ID` and
`KMS_CLIENT_SECRET` (secret). Then don't make the key below. Follow
[the key in Infisical KMS](../packages/service-token/README.md#the-key-in-infisical-kms),
which puts the public key in `SERVICE_PUBLIC_KEYS` of ws-server and rest-api.

Otherwise make the signing key. This prints no secret; it writes files into the folder
you name:

```bash
bun packages/service-token/scripts/generate-keys.ts <folder> obs-auto-switcher
```

- [ ] Put `obs-auto-switcher.signing.jwk` in `WS_SERVICE_SIGNING_JWK` of the
      switcher.
- [ ] Add the key in `public.jwks` to the `keys` list of `WS_SERVICE_JWKS`
      (ws-server) and of `REST_API_SERVICE_JWKS` (rest-api). Add it next to
      the keys that are there: the old switcher still uses its own.
- [ ] Deploy ws-server and rest-api again, then delete the folder.

## 3. Stop the old switcher

- [ ] Stop the app in Dokploy and wait until its container is gone. Don't rely
      on the deploy to do it: a deploy can run old and new side by side.
- [ ] Look at WebSocket > Topology in the admin app. There must be no auto
      switcher in it.

## 4. Start the new one in test mode

- [ ] Deploy. The log says `DRY RUN` and `ws-server socket open` twice.
- [ ] `/health` answers `"status":"dry_run"`, `"feed":"up"` and the number of
      users with a switcher.
- [ ] The topology page shows one auto switcher.

`"configs_not_loaded"` means rest-api can't be reached or doesn't know the key.

## 5. Turn off test mode

- [ ] Set `SWITCHER_DRY_RUN=0` and deploy.
- [ ] `/health` answers `"status":"ok"`. As long as it says `"dry_run"`, no
      scene is switched.

## 6. Try one real switch

Use your own account with a running cloud OBS and the switcher turned on:

- [ ] Go live from the phone. OBS switches to the live scene.
- [ ] Turn off the phone's connection for half a minute. OBS switches to the
      offline scene.
- [ ] Turn it back on. OBS switches back.
- [ ] Look at the topology page again: one auto switcher, not `×2`.

## Afterwards

- [ ] Remove the old switcher's public key from `WS_SERVICE_JWKS` and
      `REST_API_SERVICE_JWKS`, and delete its settings in Doppler.

ws-server reports `consumers.double` to Sentry when two switchers that both act
stay connected for more than three minutes. If you see it, stop one of them.

## Going back

Set `SWITCHER_DRY_RUN=1` and deploy. Then no scenes are switched
automatically, and streamers switch by hand. The old app can't be built from
the current code; a rollback to it means deploying an older image, with the new
one stopped.
