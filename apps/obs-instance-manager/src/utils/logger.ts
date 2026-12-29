import { captureMessage } from "@sentry/bun";

// Scoped debug logging, gated by the DEBUG env var (comma-separated scopes,
// or "*" for everything). Mirrors the ergonomics of the `debug` npm package
// without the dependency. No-op when DEBUG is unset, so this is safe to
// sprinkle liberally without polluting production logs.
const requestedScopes = (process.env.DEBUG ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const allEnabled = requestedScopes.includes("*");

function isEnabled(scope: string): boolean {
  return allEnabled || requestedScopes.includes(scope);
}

export function debug(scope: string, message: string, data?: unknown): void {
  if (!isEnabled(scope)) return;
  const timestamp = new Date().toISOString();
  if (data !== undefined) {
    console.log(`${timestamp} [${scope}] ${message}`, data);
  } else {
    console.log(`${timestamp} [${scope}] ${message}`);
  }
}

// Always-on structured logging for production-grade observability (unlike
// debug() above, this isn't gated by DEBUG). One JSON line per call so
// log aggregators can parse level/message/meta without a custom grok pattern.
//
// An "error" goes to Sentry too, grouped by its message, so keep ids and other
// changing parts in meta. What fixes itself or has a fallback is a "warn".
export function log(level: "info" | "warn" | "error", message: string, meta?: Record<string, unknown>): void {
  const entry = { time: new Date().toISOString(), level, message, ...meta };
  const line = JSON.stringify(entry);
  if (level === "error") {
    console.error(line);
    captureMessage(message, { level: "error", extra: meta });
  } else {
    console.log(line);
  }
}
