import { PostHog } from "posthog-node";
import { TtlCache } from "@repo/ttl-cache";
import type { AppEvent, EventMap } from "./event-map";

export { isInternalEmail } from "./internal";
export type {
  ActionArea,
  ActionErrorCode,
  AppEvent,
  EventMap,
  LoginFailure,
  PlanChangeReason,
  ProductArea,
  SetupBlockerAnswer,
  SignupChannel,
  SignupSourceProps,
  WorkflowOrigin,
} from "./event-map";

interface TrackingConfig {
  // Which app sent the event ("web-streamwizard", "discord-bot", ...). Lands on
  // every event as `app`, so a chart can tell the sources apart.
  app: string;
  // Transport failures surface here, long after trackServer returned, so the
  // caller's own try/catch never sees them.
  onError?: (error: unknown) => void;
  // Whether the account objected to analytics (the analytics_opt_outs table).
  // Answers are cached for a few minutes per account. An app that sends
  // events passes this; while it is missing, or when it fails, the event is
  // not sent.
  isOptedOut?: (userId: string) => Promise<boolean>;
}

export interface TrackOptions {
  // The visitor's own request, when the event is a reaction to one. Only its
  // user agent is forwarded: PostHog derives `$virt_traffic_type` from
  // `$raw_user_agent` at query time, and an event without one is classed as
  // "Automation", which every bot-filtered chart (web analytics included) then
  // hides. Nothing else from the request — no IP, no geo — because these
  // events don't wait for consent.
  request?: Pick<Request, "headers">;
  // For callers that can tell the account is one of ours (the web app checks
  // the email domain). Lands on the event as `internal_user: true`; an event
  // in OUTSIDE_USE_ONLY isn't sent at all. Apps that
  // only see an account id cannot tell; their events are filtered inside
  // PostHog, on the account id.
  internal?: boolean;
  // The browser reported this one (through an authenticated route) rather
  // than the server seeing it happen. Lands on the event as `relayed: true`.
  relayed?: boolean;
  // Account milestones (sign-up, an overlay created or its first OBS load,
  // clips synced, a clip folder created, Discord linked) build a person profile under the account id, so PostHog
  // can reach every account, not only the ones that accepted cookies. Only
  // the email and the Twitch display name land on it: a string sets them,
  // null removes them (account deleted), leaving them out changes nothing. Never pass a browser
  // distinct_id here or alias one to the account: the browser links itself
  // with identifyUser, and only after cookie consent.
  person?: PersonUpdate;
  // The browser's replay session, when it accepted cookies and sent one
  // along (see getReplaySessionId). Lands as `$session_id`, which ties the
  // event to that recording. Check it with parseSessionId first.
  sessionId?: string;
}

// PostHog session ids are UUIDs (v7). Anything else is dropped, not refused:
// a missing session id only means the event isn't tied to a recording.
const SESSION_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function parseSessionId(value: unknown): string | undefined {
  return typeof value === "string" && SESSION_ID.test(value) ? value : undefined;
}

export interface PersonUpdate {
  email?: string | null;
  // The Twitch display name, so a service email can greet the streamer.
  name?: string | null;
  // A setup step the account just reached. Stored once, as
  // `setup_<step>_at` with the first time, so a setup email can tell which
  // steps are still open without reading event history.
  reached?: SetupStep;
  // The account's answer on marketing email, mirrored from the
  // marketing_consents table so PostHog Workflows can filter on it. Only
  // syncMarketingConsent sets it.
  marketingEmail?: { optedIn: boolean; answeredAt: string };
}

// Setup steps per product, in the order a streamer usually takes them.
export type SetupStep = "overlay_created" | "overlay_live" | "clips_synced" | "clip_folder_created";

let config: TrackingConfig | undefined;
let client: PostHog | null | undefined;
// Opt-out answers per account. A new objection reaches every app within ttlMs.
const optOuts = new TtlCache<boolean>({ ttlMs: 5 * 60_000, maxEntries: 5000 });
// Events still waiting on their opt-out answer, so flushTracking can wait too.
const pending = new Set<Promise<void>>();

// Call once per app, before the first event.
export function configureTracking(next: TrackingConfig): void {
  config = next;
}

function report(error: unknown): void {
  if (config?.onError) config.onError(error);
  else console.error("[posthog]", error);
}

// Same source as @repo/sentry: Doppler's NODE_ENV, which the Next apps copy
// into APP_ENV at build time because their runtime NODE_ENV is always
// "production".
function environment(): string | undefined {
  return process.env.APP_ENV || process.env.NODE_ENV || undefined;
}

// Only deployed environments send. The dev Doppler configs carry the staging
// key, so without this every local click lands in the staging project.
const SENDING_ENVIRONMENTS = new Set(["production", "staging"]);

/** Whether this process sends events at all. For callers that look something up first. */
export function sendsEvents(): boolean {
  return SENDING_ENVIRONMENTS.has(environment() ?? "");
}

// How other people use the product, so our own accounts are left out here
// instead of in every chart.
const OUTSIDE_USE_ONLY = new Set<AppEvent>(["login_failed", "account_active", "plan_changed", "action_failed"]);

// Everything nobody can be named for goes under this one id.
const NOBODY = "signed-out";

// Server-side events skip the /ingest reverse proxy (that exists to dodge
// ad blockers, which don't apply here) and talk to PostHog directly.
// flushAt 1 / flushInterval 0 because route handlers and gateway callbacks
// are too short-lived for batching — an unflushed batch is a lost event.
function getClient(): PostHog | null {
  if (client !== undefined) return client;
  const key = process.env.POSTHOG_KEY ?? process.env.NEXT_PUBLIC_POSTHOG_KEY;
  if (!key) {
    client = null;
    return client;
  }
  client = new PostHog(key, {
    host: process.env.POSTHOG_HOST ?? process.env.NEXT_PUBLIC_POSTHOG_HOST ?? "https://eu.i.posthog.com",
    flushAt: 1,
    flushInterval: 0,
  });
  client.on("error", report);
  return client;
}

// The privacy policy lets anyone object to these events (they rest on
// legitimate interest, so GDPR Art. 21 applies). The list is the
// analytics_opt_outs table, read through config.isOptedOut; this env list is
// the older one and still counts until its ids are in the table.
const hasOptedOut = idList("POSTHOG_OPT_OUT_USER_IDS");

// A comma-separated env var as a membership test. Re-parsed only when the
// value changes, so a test (or a config reload) can swap it without a restart.
function idList(envKey: string): (userId: string) => boolean {
  let source: string | undefined;
  let ids = new Set<string>();
  return (userId) => {
    const current = process.env[envKey] ?? "";
    if (current !== source) {
      source = current;
      ids = new Set(
        current
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean),
      );
    }
    return ids.has(userId);
  };
}

// Records something an account did, keyed on the account id, whatever the
// visitor answered on the cookie banner (legitimate interest).
//
// $process_person_profile: false unless `options.person` is given: an
// ordinary event must not create a PostHog person profile on its own. The
// event still carries the user id as distinct_id, so it attaches to the
// account's profile once a milestone event or a consenting browser has made
// one.
//
// Never throws and never waits: tracking must not be able to fail or slow the
// action it describes. The opt-out check runs after this returns. Taking the
// email off a person (account deleted) skips that check: an account that
// objected to analytics can still have an email there from before.
export function trackServer<E extends AppEvent>(
  userId: string,
  event: E,
  properties: EventMap[E],
  options?: TrackOptions,
): void {
  send(userId, event, properties, options, options?.person?.email === null);
}

// Records something that happened while nobody was signed in, such as a sign-in
// that failed before we knew whose it was. All of it shares one id and never
// makes a profile, so it counts how often and says nothing about who. That is
// also why there is no opt-out to look up.
export function trackSignedOut<E extends AppEvent>(
  event: E,
  properties: EventMap[E],
  options?: Pick<TrackOptions, "request">,
): void {
  send(NOBODY, event, properties, { request: options?.request }, true);
}

// Mirrors the account's marketing email answer onto its PostHog person, which
// is what PostHog Workflows filters marketing email on.
//
// A withdrawal is always sent, even for an account that objected to analytics:
// without it PostHog would keep a stale "yes" and could keep mailing someone
// who said no. It carries only the answer, never the email. A "yes" from an
// account that objected to analytics is not sent, so that account gets no
// marketing email until it lifts the objection.
export function syncMarketingConsent(
  userId: string,
  consent: { optedIn: boolean; answeredAt: string; source: EventMap["marketing_consent_changed"]["source"] },
  options?: Pick<TrackOptions, "request" | "internal"> & { email?: string | null },
): void {
  const person: PersonUpdate = { marketingEmail: { optedIn: consent.optedIn, answeredAt: consent.answeredAt } };
  if (consent.optedIn && options?.email) person.email = options.email;
  send(
    userId,
    "marketing_consent_changed",
    { email_opt_in: consent.optedIn, source: consent.source },
    { request: options?.request, internal: options?.internal, person },
    !consent.optedIn,
  );
}

function send<E extends AppEvent>(
  userId: string,
  event: E,
  properties: EventMap[E],
  options: TrackOptions | undefined,
  ignoreOptOut: boolean,
): void {
  try {
    const env = environment();
    if (!env || !SENDING_ENVIRONMENTS.has(env)) return;
    if (options?.internal && OUTSIDE_USE_ONLY.has(event)) return;
    if (!ignoreOptOut && hasOptedOut(userId)) return;
    const lookup = config?.isOptedOut;
    if (!ignoreOptOut && !lookup) {
      report(new Error("trackServer: no opt-out check configured, event not sent"));
      return;
    }
    const userAgent = options?.request?.headers.get("user-agent");
    const app = config?.app;
    const capture = (optedOut: boolean | null) => {
      if (optedOut !== false) return;
      getClient()?.capture({
        distinctId: userId,
        event,
        // Ours go last so a caller's properties can't switch the profile back
        // on or relabel the environment.
        properties: {
          ...properties,
          ...(userAgent ? { $raw_user_agent: userAgent } : {}),
          ...(app ? { app } : {}),
          ...(options?.internal ? { internal_user: true } : {}),
          ...(options?.relayed ? { relayed: true } : {}),
          ...(parseSessionId(options?.sessionId) ? { $session_id: options?.sessionId } : {}),
          environment: env,
          ...personProperties(options?.person),
        },
      });
    };
    // A failed lookup is reported and the event dropped: better a missing
    // event than one from someone who objected.
    // The bypass skips the cache too, so it never stores a "not opted out"
    // answer for an account that did object.
    // It goes after the events still waiting on theirs, so an earlier one can't
    // put back what this one takes off the person.
    const answer =
      ignoreOptOut || !lookup ? Promise.allSettled([...pending]).then(() => false) : optOuts.fetch(userId, () => lookup(userId));
    const done: Promise<void> = answer
      .then(capture)
      .catch(report)
      .finally(() => pending.delete(done));
    pending.add(done);
  } catch (error) {
    report(error);
  }
}

// The person side of an event. Without an update the event stays personless;
// with one, PostHog creates or updates the profile and only the email, the
// display name, the setup steps and the marketing email answer move.
function personProperties(person: PersonUpdate | undefined): Record<string, unknown> {
  if (!person) return { $process_person_profile: false };
  const set: Record<string, unknown> = {};
  if (person.email) set.email = person.email;
  if (person.name) set.name = person.name;
  if (person.marketingEmail) {
    set.email_marketing_opt_in = person.marketingEmail.optedIn;
    set.email_marketing_answered_at = person.marketingEmail.answeredAt;
  }
  const unset = [person.email === null && "email", person.name === null && "name"].filter(
    (key): key is string => typeof key === "string",
  );
  return {
    ...(Object.keys(set).length > 0 ? { $set: set } : {}),
    ...(person.reached ? { $set_once: { [`setup_${person.reached}_at`]: new Date().toISOString() } } : {}),
    ...(unset.length > 0 ? { $unset: unset } : {}),
  };
}

// For tests: forget every cached opt-out answer.
export function resetOptOutCache(): void {
  optOuts.clear();
}

// Await before a deliberate exit (SIGTERM on deploy), or the events still in
// flight go down with the process.
export async function flushTracking(): Promise<void> {
  try {
    await Promise.allSettled([...pending]);
    await client?.shutdown();
  } catch (error) {
    report(error);
  }
}
