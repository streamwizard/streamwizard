import type { ActionArea, ActionErrorCode } from "@repo/posthog/server";

// What `action_failed` says about a failed server action: the part of the
// product and the kind of error, both from a fixed list. Never the message: it
// can hold a title, a name or what someone typed.

// The area of the tag an error is reported under ("workflows.save",
// "actions/ingest-keys"). A new tag needs a line here, or it lands in "other".
const AREAS: Record<string, ActionArea> = {
  overlays: "overlays",
  "overlays-preview": "overlays",
  widgets: "widgets",
  clips: "clips",
  "clip-folders": "clips",
  vods: "vods",
  assets: "media",
  "media-folders": "media",
  "media-uses": "media",
  "media-downloads": "media",
  workflows: "workflows",
  values: "workflows",
  commands: "workflows",
  quotes: "workflows",
  timers: "workflows",
  queue: "workflows",
  "ingest-keys": "irl",
  "ingest-output-keys": "irl",
  "auto-switcher": "irl",
  irl: "irl",
  "cloud-obs": "cloud_obs",
  "node-token": "cloud_obs",
  discord: "discord",
  twitch: "twitch",
  "reader-comments": "reader_comments",
  settings: "account",
  onboarding: "account",
  "marketing-consent": "account",
  "setup-blocker": "account",
  "delete-account": "account",
  "request-data": "account",
  "discord-link": "account",
  "sign-in-methods": "account",
  auth: "account",
};

export function actionArea(tag: string): ActionArea {
  const name = /^(?:actions\/)?(?:user\/)?([a-z-]+)/.exec(tag)?.[1] ?? "";
  return (Object.hasOwn(AREAS, name) && AREAS[name]) || "other";
}

const NO_ANSWER = new Set([
  "ECONNREFUSED",
  "ECONNRESET",
  "EHOSTUNREACH",
  "ENOTFOUND",
  "EAI_AGAIN",
  "EPIPE",
  "ERR_NETWORK",
  "ConnectionRefused",
  "FailedToOpenSocket",
]);
const TOO_LATE = new Set(["ECONNABORTED", "ETIMEDOUT", "57014"]);
const BY_CODE: Record<string, ActionErrorCode> = { "23505": "conflict", "42501": "denied", PGRST116: "not_found" };
const BY_STATUS: Record<number, ActionErrorCode> = {
  401: "denied",
  403: "denied",
  404: "not_found",
  408: "timeout",
  409: "conflict",
  429: "rate_limited",
  504: "timeout",
};
/** A Postgres SQLSTATE or a PostgREST code. A system code such as EPIPE has no digit. */
const DATABASE_CODE = /^(?:(?=.*\d)[0-9A-Z]{5}|PGRST\d+)$/;

export function actionErrorCode(error: unknown): ActionErrorCode {
  if (error === null || typeof error !== "object") return "unknown";
  const { name, code, status, response, $metadata, cause } = error as {
    name?: unknown;
    code?: unknown;
    status?: unknown;
    response?: { status?: unknown };
    $metadata?: { httpStatusCode?: unknown };
    cause?: unknown;
  };
  if (name === "ZodError" || name === "$ZodError") return "invalid_data";
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  if (typeof code === "string") {
    if (TOO_LATE.has(code)) return "timeout";
    if (NO_ANSWER.has(code)) return "network";
    if (DATABASE_CODE.test(code)) return BY_CODE[code] ?? "database";
    // supabase-js answers with an empty code when the request got no answer.
    if (code === "" && "details" in error) return "network";
  }
  const answered = response?.status ?? $metadata?.httpStatusCode ?? status;
  if (typeof answered === "number" && answered >= 400) return BY_STATUS[answered] ?? "service";
  return cause ? actionErrorCode(cause) : "unknown";
}
