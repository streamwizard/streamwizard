// Safe summaries of HTTP client errors for logs and Sentry.
//
// An axios error carries the whole request: `config` (params, headers, body)
// and `request` (the raw socket, headers included). Logging or reporting the
// error object prints all of that. These helpers keep only what says what
// failed: method, path, status, error code and the error fields of the
// response body.
//
// The errors discord.js throws carry the request too: its body (`requestBody`)
// and its whole address, which for an answer to an interaction holds a token.
//
// Both are detected by shape (`isAxiosError: true`, `requestBody`), so this
// package doesn't depend on either and works for any copy in the workspace.

const FIELD_MAX = 200;
/** Discord names every part of a message it refuses, a line for each. */
const DISCORD_MESSAGE_MAX = 500;
/** How deep an error's causes are looked at. */
const CAUSES_MAX = 5;

type HttpClientErrorLike = Error & {
  isAxiosError: true;
  code?: unknown;
  config?: { method?: unknown; url?: unknown; baseURL?: unknown };
  response?: { status?: unknown; statusText?: unknown; data?: unknown };
};

/** DiscordAPIError, HTTPError and RateLimitError of @discordjs/rest. */
type DiscordRequestErrorLike = Error & { method: string; url: string; status?: unknown; retryAfter?: unknown };

function isDiscordRequestError(error: unknown): error is DiscordRequestErrorLike {
  if (!(error instanceof Error)) return false;
  const { method, url } = error as { method?: unknown; url?: unknown };
  // A request that a rate limit stopped has no body, but does have the part of the address it counts for.
  return typeof method === "string" && typeof url === "string" && ("requestBody" in error || "majorParameter" in error);
}

/** True for axios errors (any axios version or copy). */
export function isHttpClientError(error: unknown): error is HttpClientErrorLike {
  return error instanceof Error && (error as { isAxiosError?: unknown }).isAxiosError === true;
}

function text(value: unknown, max = FIELD_MAX): string | undefined {
  if (typeof value !== "string" || value === "") return undefined;
  return value.length > max ? `${value.slice(0, max)}…` : value;
}

/** In Discord's paths the part after the id of a webhook or an interaction is a token. */
const withoutTokens = (path: string): string => path.replace(/\/(webhooks|interactions)\/(\d+)\/[^/]+/g, "/$1/$2/[token]");

/** The request path without query string, fragment or token; never the host. */
const requestPath = (url: unknown, baseURL?: unknown): string => withoutTokens(pathOf(url, baseURL));

function pathOf(url: unknown, baseURL: unknown): string {
  if (typeof url !== "string" || url === "") return "?";
  // Joined the way axios does: a relative url is appended to baseURL.
  const absolute = /^([a-z][a-z\d+\-.]*:)?\/\//i.test(url);
  const full =
    !absolute && typeof baseURL === "string" && baseURL !== ""
      ? `${baseURL.replace(/\/+$/, "")}/${url.replace(/^\/+/, "")}`
      : url;
  try {
    return new URL(full, "http://relative.invalid").pathname;
  } catch {
    return full.replace(/^([a-z][a-z\d+\-.]*:)?\/\/[^/]*/i, "").split(/[?#]/)[0] || "/";
  }
}

/** Twitch (and most JSON APIs) answer errors with `{ error, message }`. */
function responseFields(data: unknown): string | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const { error, message } = data as { error?: unknown; message?: unknown };
  const parts = [text(error), text(message)].filter(Boolean);
  return parts.length ? parts.join(": ") : undefined;
}

function describeHttpClientError(error: HttpClientErrorLike): string {
  const method = typeof error.config?.method === "string" ? error.config.method.toUpperCase() : "?";
  const path = requestPath(error.config?.url, error.config?.baseURL);
  const status = typeof error.response?.status === "number" ? error.response.status : undefined;
  const code = text(error.code);

  let line = `${method} ${path} -> ${status ?? code ?? "no response"}`;
  const fields = responseFields(error.response?.data);
  if (fields) line += ` (${fields})`;
  // Axios's own "Request failed with status code N" adds nothing to the status;
  // anything else (timeouts, DNS, a message set by our own code) is kept.
  const message = text(error.message);
  if (message && !/^Request failed with status code \d+$/.test(message)) line += ` ${message}`;
  return line;
}

function describeDiscordRequestError(error: DiscordRequestErrorLike): string {
  const waits = typeof error.retryAfter === "number" ? `rate limit, ${error.retryAfter} ms to wait` : "no response";
  const outcome = typeof error.status === "number" ? error.status : waits;
  const message = text(error.message, DISCORD_MESSAGE_MAX);
  return `${error.method.toUpperCase()} ${requestPath(error.url)} -> ${outcome}${message ? ` (${message})` : ""}`;
}

/** What went wrong with a request, for an error that carries the request. Null for every other value. */
function describeRequest(error: unknown): string | null {
  if (isHttpClientError(error)) return describeHttpClientError(error);
  return isDiscordRequestError(error) ? describeDiscordRequestError(error) : null;
}

/**
 * One line that says what went wrong, safe to log. For an axios error:
 * `POST /oauth2/token -> 400 (Invalid refresh token)`, and the same for one of
 * discord.js. For any other Error: `Name: message`. Never includes request
 * config, params, headers, bodies or tokens.
 */
export function describeError(error: unknown): string {
  const request = describeRequest(error);
  if (request !== null) return `${(error as Error).name}: ${request}`;
  if (error instanceof Error) return `${error.name}: ${error.message}`;
  // Error-shaped values that aren't Error instances, like Supabase's { code, message }.
  if (error !== null && typeof error === "object") {
    const { code, message } = error as { code?: unknown; message?: unknown };
    const msg = text(message);
    if (msg) return text(code) ? `${text(code)}: ${msg}` : msg;
  }
  return text(String(error)) ?? "unknown error";
}

/**
 * For reportError / captureException: an error of axios or discord.js becomes a
 * plain Error with describeError's summary and the original stack, so nothing
 * from the request reaches the console or Sentry. An error that has one as its
 * cause becomes a copy with a safe cause. Every other value is returned unchanged.
 */
export function toSafeError(error: unknown): unknown {
  return makeSafe(error, CAUSES_MAX);
}

function makeSafe(error: unknown, causesLeft: number): unknown {
  if (!(error instanceof Error)) return error;
  const request = describeRequest(error);
  if (request === null) {
    const cause = causesLeft > 0 ? makeSafe(error.cause, causesLeft - 1) : error.cause;
    if (cause === error.cause) return error;
    const copy = new Error(error.message, { cause });
    copy.name = error.name;
    copy.stack = error.stack;
    return copy;
  }
  const safe = new Error(request);
  safe.name = error.name;
  if (error.stack) {
    // The stack starts with the original message, which can have more than one line; the frames are kept.
    const frames = error.stack.split("\n").slice(error.message.split("\n").length).join("\n");
    safe.stack = frames ? `${safe.name}: ${safe.message}\n${frames}` : `${safe.name}: ${safe.message}`;
  }
  return safe;
}
