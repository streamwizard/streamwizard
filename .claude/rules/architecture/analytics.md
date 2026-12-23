---
paths:
  - "packages/posthog/**"
  - "apps/web-streamwizard/src/**"
  - "apps/web-admin/src/**"
  - "apps/web-overlay/src/**"
  - "**/*posthog*"
  - "**/*analytics*"
  - "**/*track*"
---

# Product analytics (PostHog)

Part of the StreamWizard rulebook; Claude Code loads it automatically when working on matching files. The golden rules are in [ARCHITECTURE.md](../../../ARCHITECTURE.md).

- **All analytics go through `@repo/posthog`.** No direct `posthog-js` / `posthog-node` calls in apps, and no second analytics tool.
- **Every event is declared in the event map** in `packages/posthog` (name and properties) before it's used, so names stay consistent and typed.
- **Names:** `snake_case`, `<object>_<past-tense verb>` (`overlay_created`, `clip_downloaded`, `obs_instance_started`). Properties are `snake_case` too.
- **Reading numbers back** out of PostHog happens in one place, rest-api's `modules/cms/content-stats`: a daily job, totals only, stored in our own table. Pages and actions never query PostHog.
- **Track outcomes on the server** where possible (in the server action or service, after the work succeeded), not button clicks in the browser. Client events are for things only the browser knows (page views, UI interactions that never reach the server).
- **Privacy (GDPR):**
  - No personal data in event properties: no emails, IPs, chat messages, Twitch usernames or stream titles. Use internal ids.
  - Person properties from the browser (`identifyUser`, after consent) are limited to the account id, Twitch id, display name and the internal-user flag. Never email, avatar or IP from the browser, even where the `UserProperties` type would allow it; the email is set server-side only (milestones, below).
  - Browser tracking follows the cookie banner: until a visitor accepts, it stays cookieless (no persistent identifiers) and nothing is identified.
  - Server events (`trackServer` from `@repo/posthog/server`) rest on legitimate interest: keyed on the account id, `$process_person_profile: false` unless the event is an account milestone (below), only the user agent taken from the request, skipped for accounts in the `analytics_opt_outs` table (every app passes `isOptedOut` to `configureTracking`; the older `POSTHOG_OPT_OUT_USER_IDS` list still counts), and only sent from staging and production. Don't add properties that would turn them into a profile.
  - **Account milestones** build a server-side person profile under the account id, so PostHog can reach every account whatever it answered on the cookie banner: `login_completed` (sign-up and every Twitch sign-in), `overlay_created`, `overlay_went_live` (the account's first OBS load), `clips_synced`, `clip_folder_created` and `discord_linked`, sent with `person` (`trackServer`) or `profile: "update"` (web app `track`). The person properties set on the server are `email` and `name` (the Twitch display name, for greeting in service emails), both read from the session, never from the browser (`account_deleted` removes both with `profile: "forget"`), the first time each setup step was reached (`setup_<step>_at`, set once through `reached`, so setup emails know what is still open), and the marketing email answer (below). Adding a milestone or a person property is a privacy policy change: update the policy in the same PR.
  - **Marketing email consent** lives in the `marketing_consents` table (answer, time, source, wording version) and is mirrored onto the person as `email_marketing_opt_in` / `email_marketing_answered_at` by `syncMarketingConsent` (web app: `trackMarketingConsent`), never by hand. A "no" is sent even for accounts in `analytics_opt_outs`, so PostHog can never keep a stale "yes"; a "yes" from such an account is not sent. Marketing workflows in PostHog filter on `email_marketing_opt_in = true`; service workflows (about the account itself) don't need it but carry no offers. Email open and click tracking stays off.
  - **Email categories and the opt-out list.** Setup emails use the `setup_emails` category, marketing emails `product_news` (`EMAIL_CATEGORY` in `@repo/posthog/messaging`). Both are PostHog "marketing" categories so the unsubscribe link works; never send them as transactional, which ignores opt-outs. The two sides stay in step both ways: saving an answer in the web app also updates PostHog's opt-out list for `product_news` (`syncMarketingEmailOptOut`; a yes lifts an earlier unsubscribe), and rest-api's `/webhooks/posthog/email-unsubscribe` (fed by a PostHog webhook destination on `$workflows_email_unsubscribed`) records an unsubscribe from `product_news` or from all marketing as a no with source `email_unsubscribe`, for every account with that email address (PostHog records unsubscribes under the address, not the account; the destination sends `{email, category}` with the category id mapped to its key). Leaving `setup_emails` stays in PostHog only.
  - **Never alias or merge** a server profile with a browser distinct_id, and never send a browser distinct_id to the server. The browser links itself to the account with `identifyUser`, only after cookie consent.
  - Session replay masks inputs and text by default; unmask only what's safe. Our own copy is unmasked with `data-record="true"` on the element that directly holds the text (`packages/posthog/src/replay-mask.ts`): only literal copy and our own constants, never a Twitch name, clip or overlay title, chat or anything typed, not even as one `{variable}` among literal words. An element that puts private data in an attribute (the overlay URL in an `href`) gets `ph-no-capture`, because replay records attributes as they are.
  - Events sent through our server carry `$session_id` only when the browser accepted cookies and sent it (`getReplaySessionId()`), so they land on that visit's recording.
  - The PostHog data warehouse reads only the `analytics` schema views (safe columns, opted-out accounts left out) through full-refresh syncs; see `docs/compliance-workflows.md` 3.1.
  - Retention follows the configured 12-month limit; don't build features that need older raw events.
- **Workflow events** (`workflow_*`) carry ids, counts and our own step types and template slugs. Never a workflow's or step's name, a step's settings, or a library slug (it is made from the name). Creating and saving are tracked in `persistWorkflow`, so every way to make a workflow is counted once.
- **Don't track in overlays at viewer scale.** web-overlay runs in OBS for every stream. The only overlay events are `overlay_loaded` (once per page load) and `overlay_heartbeat` (every 5 minutes), sent through `/api/telemetry` and keyed on the overlay's owner. Never one event per viewer, chat message, alert or frame; count those into the heartbeat instead.
- **No feature flags today.** PostHog flag requests are disabled in `initPostHog`. Ship behind a plan check ([paid-features.md](paid-features.md)) or an env var in the app's `env.ts`. If flags are ever needed, add a typed helper to `@repo/posthog` first, and remove each flag with its code path once it's fully rolled out.
