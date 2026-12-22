# @repo/supabase

Shared database client and utility functions for the StreamWizard platform, built on top of [Supabase](https://supabase.com/).

## 🚀 Overview

This package centralizes all database interactions, ensuring consistent schema access and helper logic across all applications in the monorepo.

## 🛠 Features

- **Centralized Client**: Single source of truth for the Supabase client initialization.
- **Type Safety**: Includes generated types for the entire database schema.
- **Token Cryptography**: Secure helpers for encrypting and decrypting Twitch tokens before storage.
- **Migrations**: Tracks the evolution of the database schema (see `migrations/`).

## 📁 Entry points

Every entry point is listed in `exports` in `package.json`; anything else is private.

- `@repo/supabase`: the service-role `supabase` client and the `Database` / `Json` types.
- `@repo/supabase/next/server`, `/next/client`, `/next/admin`, `/next/proxy`: clients for the Next apps.
- `@repo/supabase/anon`, `/request-client`: the anon client and a per-request client.
- `@repo/supabase/auth/session-strength`: the admin session-strength check.
- `@repo/supabase/auth/auth-outage`: tells "Supabase Auth didn't answer" apart from "signed out".
- `@repo/supabase/auth/safe-next-path`: checks that a `?next=` value is a path on this site.
- `@repo/supabase/crypto`: AES-256-GCM encryption for tokens, node keys, OBS/VNC passwords and ingest output keys, with a keyring for rotation.
- `@repo/supabase/overlay-slug`: overlay URL slugs: generating them, spotting the old short ones and the date those stop loading.
- `@repo/supabase/types/supabase`: the generated `Database` types (type-only, safe in client code).
- `@repo/supabase/queries/*`: every file in `src/queries/`, by its path. One file per domain, with related files grouped in a folder named after the domain (`queries/discord/voice`, `queries/tickets/config`, `queries/obs-nodes/instances`, `queries/twitch/tokens`). No barrels: import the file that has the function.

Internal helpers (`with-metrics`, `clip-folder-utils`, `fetch-all-pages`) live in `src/lib/` and are never exported.

## 🔑 Environment variables

- `SUPABASE_URL` (falls back to `NEXT_PUBLIC_SUPABASE_URL`), `SUPABASE_SECRET_KEY`: the service-role client.
- `SUPABASE_PUBLIC_KEY`, `NEXT_PUBLIC_SUPABASE_ANON_KEY`: the anon and Next clients.
- `TOKEN_ENCRYPTION_KEY`, `TOKEN_ENCRYPTION_KEYS`, `TOKEN_ENCRYPTION_KEY_ID`: the token keyring used by `crypto`, the Twitch token helpers and the ingest output keys (parsed in `src/env.ts`, on first use).

## 🔐 Rotating the token key

Each ciphertext names the key it was written with: `<keyId>:<base64>`. A ciphertext without a prefix belongs to the original key, `TOKEN_ENCRYPTION_KEY`, and while that key is current new writes stay unprefixed.

1. Generate a key (`openssl rand -hex 32`) and add it to `TOKEN_ENCRYPTION_KEYS` as `<id>:<hex>` (for example `2027a:...`) in every app that decrypts: rest-api, web-streamwizard, web-admin, web-overlay, streamwizard-bot, obs-auto-switcher. Deploy. Nothing changes yet.
2. Set `TOKEN_ENCRYPTION_KEY_ID=<id>` in the same apps and deploy. New writes use the new key; old rows still decrypt with the old one. Twitch tokens move over on their own at the next refresh.
3. Run `bun run reencrypt-secrets` in `apps/rest-api` with its Doppler config (a dry run; add `--apply` to write). It re-encrypts every column in `queries/secrets/encrypted-columns.ts` and prints how many rows sit on each key id.
4. When the report shows no rows on the old id, remove the old key. (Retiring `TOKEN_ENCRYPTION_KEY` itself also needs the apps' env schemas to stop requiring it.)

A new encrypted column goes in `ENCRYPTED_COLUMNS` so rotation reaches it.

## 🏁 Usage

```typescript
import { supabase } from "@repo/supabase";

const { data, error } = await supabase
  .from("broadcaster_live_status")
  .select("*")
  .eq("is_live", true);
```

## 🛠 Database Schema

Key tables managed by this package:

- `integrations_twitch`: Stores user tokens and profile data.
- `broadcaster_live_status`: Real-time tracking of who is live.
- `stream_events`: Historical log of all processed EventSub events.
- `stream_viewer_counts`: Snapshots of viewer counts for analytics.
