// Server log lines for the viewer (SWIRL-506): ANSI colour codes stripped,
// a leading timestamp dropped, and JSON lines (obs-instance-manager's `{time, level, message, ...}`) as one
// readable line: level, message, then key=value for the rest.

/** The Live services whose logs we read (here so the browser can order them without the Loki reader). */
export const LOKI_SERVICES = ["ingest", "ingest-b", "switcher", "obs-instance-manager", "rest-api", "ws-server"] as const;

// CSI sequences (colours, cursor moves) and the two-byte escapes.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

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
  const parts = [level != null ? value(level).toUpperCase() : null, message != null ? value(message) : msg != null ? value(msg) : null];
  for (const [k, v] of Object.entries(rest)) parts.push(`${k}=${value(v)}`);
  return parts.filter((p) => p !== null && p !== "").join(" ");
}
