# @repo/sentry

Our settings for [Sentry](https://sentry.io), where unexpected errors go. It takes secrets and personal data out of an error before it is sent.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/sentry` | `getSentryOptions`, `reportError`, `reportFatal`, `flushSentry` |
| `@repo/sentry/request-failure` | Why a server action call got no answer in the browser: no connection, an outdated page, or something to report |
| `@repo/sentry/safe-error` | A short, safe description of an error |
| `@repo/sentry/throttle` | Stops one repeating error from being sent a thousand times |

```ts
import { reportError } from "@repo/sentry";

try {
  await syncClips();
} catch (error) {
  reportError(error, "clips.sync");
}
```

The app passes in the Sentry address (DSN). No DSN means nothing is sent.

## Settings

| Variable | What it is |
|---|---|
| `APP_ENV, NODE_ENV` | The environment name |
| `SENTRY_RELEASE` | Which version is running |

## Who uses it

The Next.js apps set it up in `sentry.*.config.ts`, and these Bun services in `src/sentry.ts`: rest-api, ws-server, both bots, the workflow engine, the alert worker and the OBS instance manager (errors only). The Rust services and the docs don't use it.
