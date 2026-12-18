// Server log lines for the viewer (SWIRL-506): ANSI colour codes stripped,
// and JSON lines (obs-instance-manager's `{time, level, message, ...}`) as one
// readable line: level, message, then key=value for the rest.

// CSI sequences (colours, cursor moves) and the two-byte escapes.
const ANSI = /\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-Z\\-_]/g;

export const stripAnsi = (line: string) => line.replace(ANSI, "");

const value = (v: unknown) => (typeof v === "string" ? v : JSON.stringify(v));

export function formatLogLine(raw: string): string {
  const line = stripAnsi(raw);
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
