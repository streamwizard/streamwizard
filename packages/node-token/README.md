# @repo/node-token

60-second Ed25519 tokens for calls to an OBS node's API (obs-instance-manager). A token names one node, one action (scope) and, where it applies, one instance. Nodes and rest-api check it with public keys, so neither can make one from what it checks with.

## Entry points

- `@repo/node-token`: `signNodeToken()`, `verifyNodeToken()`, the scope lists and types. `BROWSER_NODE_SCOPES` is what a streamer's browser can ask web-streamwizard for: every user scope except `obs:command`.
- `@repo/node-token/verify`: `verifyNodeToken()` alone, for the node. It imports nothing that signing needs.
- `@repo/node-token/policy`: the scopes, the signers and what each may sign.
- `@repo/node-token/teardown`: `destroyInstancesOnNodes()`, removes a user's instances from their nodes when the account is deleted. Pass `adminUserId` when an admin deletes someone else's account.
- `bun packages/node-token/scripts/generate-key.ts <signer> <out-dir>`: makes one key pair, written to files and never printed.

## Who may sign what

Every signer has its own key. `svc` in the key names the signer, and `src/policy.ts` lists what it may sign:

| Signer (`svc`) | Role | Scopes |
|----------------|------|--------|
| `web-admin` | `admin` | `admin:instances`, `admin:ws-ticket` |
| `web-streamwizard` | `user` | every user scope except `obs:command` |
| `rest-api` | `user` | `instances:delete` (account deletion), `instances:control` and `obs:command` (Cloud OBS for the StreamWizard Live app) |

`obs:command` lets rest-api fetch a ticket for one user's running instance: `POST /obs/instances/:id/ws-ticket` on the node, single use, valid for 30 seconds. The phone opens `/obs/instances/:id/ws` with it and talks to OBS over that socket itself. The node decides which requests pass (`TOKEN_ALLOWED_REQUESTS` in `apps/obs-instance-manager/src/services/obs/obs-command.ts`); rest-api doesn't see them. The node's `/obs/instances/:id/command` route refuses node tokens.

How a key is treated:

| Key | `signNodeToken` | `verifyNodeToken` | rest-api at boot |
|-----|-----------------|-------------------|------------------|
| known `svc` | refuses anything outside the table | refuses anything outside the table | accepted |
| no `svc` | signs as before | checks as before, without the table | accepted, one warning with the key id |
| unknown `svc` | refuses | refuses | refuses to start |
| same `kid` twice | n/a | refuses | refuses to start |

Accepting a key without `svc` is temporary. It goes away in the last step of the rollout below.

## Variables

| Variable | Read by | What |
|----------|---------|------|
| `NODE_TOKEN_SIGNING_JWK` | this package, in web-admin, web-streamwizard and rest-api | That app's own private key. Secret. Without it the app signs with its key in Infisical KMS, see [`@repo/service-token`](../service-token/README.md#the-key-in-infisical-kms). |
| `NODE_TOKEN_PUBLIC_JWKS` | rest-api, which checks tokens with it and sends it to nodes in `GET /api/obs-nodes/me` | `{"keys":[...]}` with the public key of every signer. Not secret. |

`NODE_TOKEN_SIGNING_JWK` has the same name in all three apps but needs a different value in each. The containers start with `doppler run`, which puts Doppler's value over one set on the deployment. So where apps read the same Doppler config, the variable can't stay in that config: set it on each app's own deployment first (in every environment that reads the config), then remove it from the config.

## Rollout: from one shared key to one key per signer

Do staging first, then production. If both read one Doppler config, a changed value reaches both at their next restart: then finish step 1 in both before step 3. Every step can stay as it is for days. Keep the old private and public key until step 5 is done.

1. **Deploy the code, change no settings.** First check that no `kid` appears twice in `NODE_TOKEN_PUBLIC_JWKS`. Then deploy rest-api, web-admin and web-streamwizard, in any order. The current key has no `svc`, so everything works as before, and rest-api logs `[node-token] NODE_TOKEN_PUBLIC_JWKS keys without svc`.
   - *Roll back:* deploy the previous version. It ignores `svc`, so this is also safe after any later step.
2. **Make the keys.** Run `generate-key.ts` for `web-admin`, `web-streamwizard` and `rest-api`, with a private folder outside the repo as `<out-dir>`.
3. **rest-api: add the public keys.** In `NODE_TOKEN_PUBLIC_JWKS`, put the key from each `<signer>.public.jwks` next to the old one, so `keys` has four entries. Don't add `svc` to the old key, and don't remove it. Restart rest-api, then wait until every node has fetched the new list (rest-api caches its answer for 30 seconds; a node asks on its own schedule).
   - *Roll back:* put the old value back and restart rest-api. Only while no app signs with a new key.
4. **Switch the signing keys, one app at a time.** Set the app's `NODE_TOKEN_SIGNING_JWK` to its `<signer>.signing.jwk`, restart it and check it before the next one:
   1. web-admin: open an instance's OBS desktop and stop and start it.
   2. web-streamwizard: open the OBS viewer, launch an instance and open its media files.
   3. rest-api: it signs for account deletions and for Cloud OBS in the StreamWizard Live app. Check that it starts, that the app can start an instance, and that the next deletion of an account with an instance reports no `accounts.delete: cloud_obs` error.
   - *Roll back:* put the old signing key back in that app and restart it. Its public key is still listed.
5. **rest-api: drop the old public key.** A few minutes after the last switch, remove the key without `svc` from `NODE_TOKEN_PUBLIC_JWKS` and restart rest-api. The warning is gone.
   - *Roll back:* add the old public key again and restart rest-api. Do this before any app goes back to the old signing key.
6. **Nodes: deploy the obs-instance-manager version that checks `svc`.** See below.
   - *Roll back:* deploy the previous node version.
7. **Make `svc` required.** A later PR removes the temporary rule from `verifyNodeToken` and rest-api's env schema, once step 5 is done in every environment.

Afterwards, delete the out dirs and the old private key.

**Rotating one signer later:** make a new pair for it, add its public key, restart rest-api, wait for the nodes, switch that app's signing key, and remove its old public key a few minutes later.

## What obs-instance-manager needs

A node checks tokens with this package (`@repo/node-token/verify`), and asks for a key that names its signer: no `svc`, an unknown one, or one that may not sign the token's role and scope is refused. It fetches the public keys again when it sees a `kid` it doesn't know.

The table is part of the node's image, so a node only gets a change when its manager is updated. A new scope or signer goes to the nodes first, then to the app that signs it.

A node of a version from before `svc` keeps working through steps 1 to 5 as long as it ignores members it doesn't know in the keys, picks the key by the token's `kid`, and fetches the list again without a restart. If it doesn't, restart the node service in steps 3 and 5.
