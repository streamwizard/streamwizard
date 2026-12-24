# @repo/alerting

The rules that decide when something is wrong with StreamWizard, and the code that tells us about it.

## What you can import

| Import | What it gives you |
|---|---|
| `@repo/alerting` | Everything below, in one import |
| `@repo/alerting/engine` | Runs the rules once and works out what changed |
| `@repo/alerting/rules` | The list of all rules |
| `@repo/alerting/notify` | Sends an alert to Discord and Telegram |
| `@repo/alerting/probes` | Checks if our services answer |
| `@repo/alerting/state` | Remembers which alerts are open |
| `@repo/alerting/thresholds` | The numbers the rules compare with |
| `@repo/alerting/types` | The TypeScript types |
| `@repo/alerting/home-env` | Which environment watches the shared machines |

## Add a rule

Put it in the file in `src/rules/` that fits, with a test next to it. Rules get their data handed to them, so you can test one without a database.

Say what missing data means. A rule that reads the state of something gives `withoutData`: which of the open alerts it had no data about. Those stay open. `thresholdRule` and `absenceRule` do this for you. A rule that counts events (crashes, errors, reconnects) leaves it out, because no events is good news.

A job made with `createIntervalJob` in rest-api needs no rule of its own: `job.stopped` warns when it misses two rounds.

## When something goes wrong

- **A rule can't be checked** (a query fails, takes too long or has no recent numbers): its alerts stay as they were.
- **One machine or service sends nothing anymore:** its open alerts stay open, however long it takes. Good data closes them. So does taking it out on purpose: a node in maintenance or removed, a VM rule switched off, an app scaled to zero. For anything else that is gone for good, press "Close" on the alerts page in the admin.
- **The database can't be reached:** the run goes on with the nodes, rule settings and channels it read last. Rules that need to know who is live wait until it is back. What changed in the meantime is saved as soon as that works again.
- **A message reached no channel:** it is sent again after a minute, until one channel gets it. That goes for a new alert, a worse one and a resolved one.
- **Discord or Telegram is slow or hangs:** one pass sends for at most 45 seconds, and Telegram doesn't wait for Discord. What is left goes out in the next passes.
- **The worker restarts while it is sending:** each message that arrived is noted at once, so only the rest is sent.
- **An alert starts while it is silenced:** you get the message when the silence ends, if it is still going on.

## Settings

| Variable | What it is |
|---|---|
| `INFLUXDB_URL` | Where the metrics are. Required |
| `SUPABASE_URL` | The database. Required |
| `ALERT_ENV` | `prod`, `staging` or `dev` |
| `TICK_SECONDS` | Seconds between two runs. Default 15 |
| `ALERT_LOCK_ENABLED` | `false` turns off the lock that stops two workers running at once |
| `DISCORD_BOT_TOKEN, ALERT_DISCORD_CHANNEL_ID` | Optional: send alerts to Discord |
| `TELEGRAM_BOT_TOKEN, TELEGRAM_CHAT_ID` | Optional: send alerts to Telegram |
| `WS_SERVER_URL, STREAMWIZARD_API_URL, OVERLAY_URL, *_HEALTH_URL, NETBIRD_URL` | Optional: services to check |
| `SENTRY_STATS_TOKEN` | Optional: a Sentry token that may read the organization (`org:read`). Warns when Sentry refuses errors. The organization comes from `SENTRY_DSN_ALERT_WORKER` or `SENTRY_DSN` |
| `MONITOR_BASE_URL` | Optional: adds an "Open dashboard" button to Discord alerts |

## Who uses it

`alert-worker` runs the rules. `web-admin` shows them.
