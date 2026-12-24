// Server log lines for the viewer: ANSI colour codes stripped, a leading
// timestamp dropped, and JSON lines (`{time, level, message, ...}`) as one
// readable line: level, message, then key=value for the rest.

/** The services a stream goes through. Here and not with the Loki reader, so the browser can use it for their order. */
export const LOKI_SERVICES = ["ingest", "ingest-b", "switcher", "obs-instance-manager", "rest-api", "ws-server"] as const;

// CSI sequences (colours, cursor moves) and the two-byte escapes, also as a JSON line writes them.
const ANSI = /(?:\x1b|\\u001[bB])(?:\[[0-?]*[ -/]*[@-~]|[@-Z\\-_])/g;

export const stripAnsi = (line: string) => line.replace(ANSI, "");

const value = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

/** A leading ISO time, as the Rust services print it (`2026-12-18T16:59:03.002113Z  INFO ...`). */
const LEADING_ISO = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?\s+/;

export function formatLogLine(raw: string): string {
  // The viewer shows its own (local) time for each line.
  const line = stripAnsi(raw).replace(LEADING_ISO, "");
  if (!line.startsWith("{")) return line;
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return line;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return line;
  // The viewer shows Loki's own time for each line.
  const { level, message, msg, ...rest } = parsed as Record<string, unknown>;
  delete rest.time;
  const text = message ?? msg;
  const parts = [level == null ? "" : value(level).toUpperCase(), text == null ? "" : value(text)];
  for (const [k, v] of Object.entries(rest)) parts.push(`${k}=${value(v)}`);
  return parts.filter(Boolean).join(" ");
}
