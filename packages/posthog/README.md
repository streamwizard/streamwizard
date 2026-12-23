# @repo/posthog

Product analytics with [PostHog](https://posthog.com): which features people use. The events hold no personal data.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/posthog` | For the browser: `PHProvider`, cookie consent and `captureEvent` |
| `@repo/posthog/server` | For servers: `configureTracking`, `trackServer`, `flushTracking` |
| `@repo/posthog/event-counter` | For servers: `createEventCounter`, to send a total every five minutes instead of an event each time |
| `@repo/posthog/messaging` | Emails sent through PostHog, and opting out of them |

## Add an event

Add it to the event map in `src/event-map.ts` first. The [analytics rules](../../.claude/rules/architecture/analytics.md) say what may be in an event and what may not.

## Settings

| Variable | What it is |
|---|---|
| `NEXT_PUBLIC_POSTHOG_KEY, NEXT_PUBLIC_POSTHOG_HOST` | For the browser |
| `POSTHOG_KEY, POSTHOG_HOST` | For servers |
| `APP_ENV, NODE_ENV` | The environment name that goes with each event |

## Who uses it

`web-streamwizard`, `web-overlay`, `rest-api`, `workflow-engine` and the two bots. `web-admin` only for the `account_deleted` event, which takes the email off the person.
