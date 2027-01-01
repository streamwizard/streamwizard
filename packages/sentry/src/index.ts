import {
  captureException,
  consoleLoggingIntegration,
  flush,
  type ErrorEvent,
  type Event,
  type Log,
  type Metric,
  type SpanJSON,
  type TransactionEvent,
} from "@sentry/core";
import { failureKey } from "./failure-key";
import { onlyUserId, reportedUser, stripIdentityKeys } from "./identity";
import { redactOverlayAddress } from "./overlay-address";
import { toSafeError } from "./safe-error";
import { cleanSpan } from "./span";
import { redactRestQuery, restQueryAttributes } from "./supabase";

export { createSupabaseIntegration } from "./supabase";

export interface SentryConfig {
  dsn: string;
  service: string;
}

// Patterns that must never appear in Sentry payloads.
const PII_PATTERNS: RegExp[] = [
  /oauth2?[_-]?token[\s=:]+\S+/gi,     // OAuth tokens in messages/frames
  /access_token[\s=:]+\S+/gi,
  /refresh_token[\s=:]+\S+/gi,
  /"(?:access|refresh)_token"\s*:\s*"[^"]*"/gi, // JSON-serialized token fields
  /client_secret["']?\s*[=:]\s*["']?[^\s&"',;}]+/gi, // query string, JSON and inspected objects
  /client_id=[^\s&"']+/gi,           // OAuth client id in a URL or query string
  /Bearer\s+[A-Za-z0-9\-._~+/]+=*/gi, // Authorization header values
  /eyJ[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]+\.[A-Za-z0-9\-_]*/g, // raw JWTs
  // Credentials in a query string: /ws?token=, an OAuth callback's code and
  // state, a signed storage link. A span also holds the query without its "?".
  /(?<=(?:^|[?&])(?:[\w-]*(?:token|key|secret|password|signature)|code|state|sig)=)[^\s&"'#]+/gi,
];

function redactString(value: string): string {
  return PII_PATTERNS.reduce((s, re) => s.replace(re, "[REDACTED]"), value);
}

// Log lines that are expected and carry nothing to act on, per service. Keep
// this short and say why each one is here; anything else belongs in the code
// that logs it.
const IGNORED_LOG_PATTERNS: Record<string, RegExp[]> = {
  // An overlay left open in OBS across a deploy calls server actions that no
  // longer exist. Next logs it; the overlay recovers on its next reload. In the
  // other apps the same line means someone's save failed, so it is kept there.
  "web-overlay": [/Failed to find Server Action/, /The Server Reference ID did not match the expected format/],
};

// Logs skip beforeSend entirely, so without this every token or JWT that
// reaches a console call is stored as-is. Redacts the message and every
// string attribute (the console integration puts each argument in one), and
// drops the service's known-noise lines above.
export function scrubLog(log: Log, service: string): Log | null {
  const message = String(log.message);
  if (IGNORED_LOG_PATTERNS[service]?.some((re) => re.test(message))) return null;
  log.message = redactLinksAndKeys(redactString(message));
  if (log.attributes) {
    for (const [key, value] of Object.entries(log.attributes)) {
      if (typeof value === "string") log.attributes[key] = redactLinksAndKeys(redactString(value));
    }
  }
  return log;
}

const APP_ENVS = ["production", "staging", "development"];

// NODE_ENV from Doppler is the one source for the environment name. Next.js
// apps can't read it at runtime (the standalone server.js hard-sets
// NODE_ENV=production and the browser bundle has it baked in), so their
// next.config copies it into APP_ENV at build time, while `next build` still
// has Doppler's value. Everything else reads NODE_ENV directly.
//
// Throws on anything else: reporting under a wrong or made-up environment
// splits the issue stream silently, so a misconfigured deploy should fail to
// boot instead.
export function sentryEnvironment(): string {
  const env = process.env.APP_ENV || process.env.NODE_ENV;
  if (!env || !APP_ENVS.includes(env)) {
    throw new Error(`NODE_ENV must be one of ${APP_ENVS.join(", ")} (got ${env ? `"${env}"` : "nothing"})`);
  }
  return env;
}

function scrubEvent<T extends Event>(event: T): T {
  if (event.exception?.values) {
    for (const ex of event.exception.values) {
      if (ex.value) ex.value = redactString(ex.value);
      if (ex.stacktrace?.frames) {
        for (const frame of ex.stacktrace.frames) {
          if (frame.vars) {
            for (const key of Object.keys(frame.vars)) {
              const v = frame.vars[key];
              if (typeof v === "string") frame.vars[key] = redactString(v);
            }
          }
        }
      }
    }
  }
  if (event.message) event.message = redactString(event.message);
  if (event.extra) event.extra = stripIdentityKeys(event.extra);
  return maskEvent(event);
}

// sdkProcessingMetadata holds the live SDK client and scopes. The SDK deletes
// it before it sends the event, so it is left alone.
function maskEvent<T extends Event>(event: T): T {
  dropRequestSecrets(event);
  if (event.user) event.user = onlyUserId(event.user);
  for (const key of Object.keys(event)) {
    if (key !== "sdkProcessingMetadata") assignMasked(event, key, 0);
  }
  return event;
}

// The SDK copies the whole request onto an event: Authorization and cookie
// headers, node keys, and tokens in the query string. Keep only the route and
// the browser.
function dropRequestSecrets(event: Event): void {
  if (!event.request) return;
  const { method, url, headers } = event.request;
  const userAgent = Object.entries(headers ?? {}).find(([name]) => name.toLowerCase() === "user-agent")?.[1];
  event.request = {
    ...(method && { method }),
    ...(url && { url: url.split(/[?#]/)[0] }),
    ...(userAgent && { headers: { "User-Agent": userAgent } }),
  };
}

// The SDK also writes every request and response header on the span of that
// request, as `http.request.header.<name>`, and hides only the names it knows.
// The browser is in `user_agent.original` as well.
const HEADER_ATTRIBUTE = /^http\.(?:request|response)\.header\./;

function dropHeaderAttributes(fields: object): void {
  for (const key of Object.keys(fields)) {
    if (HEADER_ATTRIBUTE.test(key)) delete (fields as Record<string, unknown>)[key];
  }
}

// When a beforeSend hook throws, the SDK drops the event and sends the crash as
// a new error that skips beforeSend, so no limit or redaction applies to it.
// One crash per trace used up the org's monthly quota in hours. An event that
// can't be cleaned is dropped here instead.
function neverThrows<E>(scrub: (event: E) => E | null): (event: E) => E | null {
  return (event) => {
    try {
      return scrub(event);
    } catch (error) {
      // Not warn or error: those are forwarded to Sentry.
      console.log("[sentry] dropped an event that could not be cleaned:", error instanceof Error ? error.message : "");
      return null;
    }
  };
}

// CMS preview links carry their secret in the path: /preview/<token>. It can
// sit anywhere in an event (request URL, breadcrumbs, span attributes, the
// transaction name), so every string is checked.
const PREVIEW_PATH = /\/preview\/[A-Za-z0-9_-]{8,}/g;

export function redactPreviewPath(value: string): string {
  return value.includes("/preview/") ? value.replace(PREVIEW_PATH, "/preview/[token]") : value;
}

// A CMS agent's key ("swcms_<id>_<secret>", @repo/cms/agent) is a secret
// wherever it turns up. Its id isn't, and says which key to turn off.
const AGENT_KEY = /(swcms_[0-9a-f]{12})_[A-Za-z0-9_-]+/g;

function redactLinksAndKeys(value: string): string {
  const masked = redactOverlayAddress(redactRestQuery(redactPreviewPath(value)));
  return masked.includes("swcms_") ? masked.replace(AGENT_KEY, "$1_[key]") : masked;
}

function maskSecrets<T>(value: T, depth = 0): T {
  if (typeof value === "string") return redactLinksAndKeys(redactString(value)) as T;
  if (depth > 12 || value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i++) assignMasked(value, i, depth);
    return value;
  }
  dropHeaderAttributes(value);
  for (const key of restQueryAttributes(value)) (value as Record<string, unknown>)[key] = "[filters]";
  for (const key of Object.keys(value)) assignMasked(value, key, depth);
  return value;
}

// Only writes when masking changed something. Events can hold frozen objects
// and getter-only properties (error causes, runtime objects); assigning to
// those throws "Attempted to assign to readonly property" in strict mode.
// Unchanged values are never written, and a property that can't be written is
// replaced when it is configurable, else left alone.
function assignMasked(target: object, key: string | number, depth: number): void {
  const holder = target as Record<string | number, unknown>;
  const current = holder[key];
  const next = maskSecrets(current, depth + 1);
  if (next === current) return;
  try {
    holder[key] = next;
  } catch {
    try {
      Object.defineProperty(target, key, { value: next, writable: true, enumerable: true, configurable: true });
    } catch {
      // Frozen and non-configurable: nothing more can be done in place.
    }
  }
}

// The free plan has no per-project rate limits, so one error thrown in a loop
// used the whole org's monthly quota in days and blinded every other project
// for three weeks (ALERT-WORKER-1, Aug–Sep 2026). This is the safety net for
// the next loop nobody has written a limit for yet: per process, the same
// error goes through at most `perKey` times a day, and all errors together at
// most `total` times a day. Repeats that are dropped don't count toward the
// total, so a stuck loop leaves room for a new error. The window is a day, not
// an hour, because the whole org gets ~167 errors a day on the free plan: 20 a
// day from one stuck loop in prod and staging is ~1.2k a month, 10 an hour
// would be ~14k. Code that already throttles its own reports (the alert engine,
// the EventSub receiver) stays under both.
export interface ErrorLimiterOptions {
  perKey: number;
  total: number;
  windowMs: number;
  now?: () => number;
}

// Two events count as "the same error" when they share type and message once
// ids and numbers are blanked out, so "clip 123 failed" and "clip 456 failed"
// share a budget.
export function errorLimitKey(event: Event): string {
  const ex = event.exception?.values?.at(-1);
  const raw = ex ? `${ex.type ?? "Error"}: ${ex.value ?? ""}` : (event.message ?? "unknown");
  return failureKey(raw);
}

export function createErrorLimiter(options: ErrorLimiterOptions): (event: Event) => boolean {
  const now = options.now ?? Date.now;
  let windowStart = now();
  let total = 0;
  const perKey = new Map<string, number>();
  const warned = new Set<string>();

  return (event: Event): boolean => {
    const t = now();
    if (t - windowStart >= options.windowMs) {
      windowStart = t;
      total = 0;
      perKey.clear();
      warned.clear();
    }
    const key = errorLimitKey(event);
    const sent = perKey.get(key) ?? 0;
    if (sent < options.perKey && total < options.total) {
      perKey.set(key, sent + 1);
      total++;
      return true;
    }

    // One line per key per window, so the log itself can't become the flood.
    const reason = sent >= options.perKey ? key : "all errors";
    if (!warned.has(reason)) {
      warned.add(reason);
      console.warn(`[sentry] dropping "${reason}" until the daily error budget resets`);
    }
    return false;
  };
}

// The apps that send traces from production: what a streamer waits for.
const TRACED_IN_PRODUCTION = new Set(["rest-api", "web-streamwizard"]);

// Our Sentry plan includes 5 million spans a month, for everything together.
// So staging sends one trace in five, and production one in twenty of two apps.
// Undefined, not 0, for the others: with 0 the SDK still follows a caller that
// sampled its own trace.
function tracesSampleRate(environment: string, service: string): number | undefined {
  if (environment === "production") return TRACED_IN_PRODUCTION.has(service) ? 0.05 : undefined;
  return environment === "staging" ? 0.2 : 1;
}

// Runs on every span, also on the ones the browser sends on their own, which
// beforeSendTransaction never sees. The SDK sends the original when this
// returns nothing, so a span that can't be cleaned is emptied instead.
function scrubSpan(span: SpanJSON): SpanJSON {
  const clean = neverThrows((original: SpanJSON) => maskSecrets(cleanSpan(original)))(span);
  if (clean) return clean;
  const { span_id, trace_id, parent_span_id, start_timestamp, timestamp, op } = span;
  return { span_id, trace_id, parent_span_id, start_timestamp, timestamp, op, data: {} };
}

const errorLimiter = createErrorLimiter({ perKey: 20, total: 200, windowMs: 24 * 60 * 60_000 });

export function getSentryOptions(config: SentryConfig) {
  const environment = sentryEnvironment();
  return {
    dsn: config.dsn,
    environment,
    // `||` not `??`, and undefined rather than "": Next inlines unset vars as
    // empty strings, and an empty release is a real release value to Sentry —
    // every event would be tagged with a release that matches no uploaded
    // source map. Undefined lets the SDK fall back to what the bundler injected.
    release: process.env.SENTRY_RELEASE || undefined,
    tracesSampleRate: tracesSampleRate(environment, config.service),
    enableLogs: true,
    sendDefaultPii: false,
    initialScope: {
      tags: { service: config.service },
    },
    beforeSend: neverThrows((event: ErrorEvent) => (errorLimiter(event) ? scrubEvent(event) : null)),
    beforeSendTransaction: neverThrows((event: TransactionEvent) => maskEvent(event)),
    beforeSendSpan: scrubSpan,
    beforeSendMetric: neverThrows((metric: Metric) => maskSecrets(metric)),
    beforeSendLog: neverThrows((log: Log) => scrubLog(log, config.service)),
  };
}

// Many SDKs (Supabase above all) return errors as values instead of throwing,
// so framework error hooks never see them — checking the error and bailing
// silently drops the only record of what went wrong. Funnel those paths
// through here before bailing. Captures via @sentry/core against whichever
// client the app initialized; the console.error keeps a trail in server logs
// where Sentry is disabled (dev) or the event never arrives.
//
// `extra` carries the per-call detail that used to live in the console.error
// message (which broadcaster, which iteration). It stays out of the `context`
// tag on purpose: tags are indexed for grouping, so folding an id into one
// gives every occurrence its own bucket and the issue never aggregates.
//
// Axios errors are reduced to toSafeError's summary first: logged or captured
// whole, they carry the request config, params and headers.
//
// Identify a person only by their StreamWizard user id (`userId`). Twitch and
// Discord identities, names and emails are dropped (see ./identity). The id is
// also set as the user of the event, so an issue counts how many people it hit.
export function reportError(error: unknown, context: string, rawExtra?: Record<string, unknown>): void {
  const safe = toSafeError(error);
  const extra = stripIdentityKeys(rawExtra);
  if (extra) console.error(`[${context}]`, extra, safe);
  else console.error(`[${context}]`, safe);
  captureException(safe, { tags: { context }, extra, user: reportedUser(extra) });
}

// Sentry batches events and sends them in the background, so a process that
// exits promptly — SIGTERM on deploy, `process.exit` after a failed startup —
// takes the queue with it. The events lost that way are exactly the ones worth
// having. Await this before any deliberate exit. Never throws and never blocks
// past the timeout: a shutdown that hangs on telemetry is worse than a missing
// event.
export async function flushSentry(timeoutMs = 2000): Promise<void> {
  try {
    await flush(timeoutMs);
  } catch {
    // No client bound (Sentry disabled in dev) or the transport failed — the
    // caller is on its way out either way.
  }
}

// An uncaughtException means a stack unwound past every handler: locks may be
// held, sockets half-written, module state half-mutated. Registering a handler
// stops the runtime from exiting on its own, so a process that "survives" one
// keeps serving from that state — the failure mode that produces the confusing
// second incident. Report, flush, exit non-zero, let the container restart.
//
// Deliberately not used for unhandledRejection: a stray rejected promise is
// usually a local mistake rather than a corrupted process, and exiting on one
// turns a logged warning into an outage.
export function reportFatal(error: unknown, context: string): void {
  const safe = toSafeError(error);
  console.error(`[${context}] fatal — exiting`, safe);
  captureException(safe);
  // Never let a hung transport hold the process open; flushSentry is already
  // bounded and never throws.
  void flushSentry().finally(() => {
    globalThis.process?.exit?.(1);
  });
}

// Forwards existing console output into Sentry Logs, so container logs survive
// a redeploy and are searchable across services instead of living in
// `docker logs` on one box. Pairs with enableLogs in getSentryOptions, which
// only opens the transport — without this nothing feeds it.
//
// Only `warn` and `error` are forwarded. `log`/`info` are routine lifecycle
// chatter (ticks, reconnects, chat traffic) that made up >95% of the volume,
// and logs are a metered category; they still print to the container output.
// Call Sentry.logger.info directly for the rare info line worth keeping.
export function createConsoleLogsIntegration() {
  return consoleLoggingIntegration({ levels: ["warn", "error"] });
}
