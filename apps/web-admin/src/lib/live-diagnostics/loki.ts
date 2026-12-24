import { z } from "zod";
import { isGuid } from "@repo/schemas/ids";
import { redactLine } from "@repo/schemas/redact";
import { LOKI_SERVICES, stripAnsi } from "@/lib/live-diagnostics/log-format";
import type { ServerRange } from "@/lib/live-diagnostics/range";
import { readJsonCapped } from "@/lib/live-diagnostics/read-capped";

// Container logs of one user's streams from Loki: the lines of the services a
// stream goes through that name the user or one of their sessions in the range,
// the newest LOKI_LIMIT, each redacted before it leaves the server.

export const LOKI_LIMIT = 2000;
const MAX_IDS = 100;
/** A live session's wire id, as the ingest logs it (`session=<16 hex>`). */
const WIRE_ID = /^[0-9a-f]{16}$/;
export const LOKI_TIMEOUT_MS = 10_000;
/** The whole answer: 2000 lines of up to a few KiB each plus JSON. Past this, Loki is "couldn't load". */
export const MAX_LOKI_BYTES = 24 * 1024 * 1024;
/** Lines past this are cut before they are redacted. */
export const MAX_LOKI_LINE = 8 * 1024;

export interface LogLine {
  timeMs: number;
  service: string;
  line: string;
}

/** `value` as a literal inside a LogQL double-quoted regex: regex metacharacters, then the string's own escapes. */
export function escapeLogqlRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/[\\"]/g, "\\$&");
}

/** The LogQL for the user and their session ids; anything that isn't a UUID or a wire id is dropped. */
export function buildLokiQuery(userId: string, sessionIds: readonly string[]): string {
  const ids = [...new Set([userId, ...sessionIds])].filter((id) => isGuid(id) || WIRE_ID.test(id)).slice(0, MAX_IDS);
  if (!ids.includes(userId)) throw new Error("Invalid user id");
  const services = LOKI_SERVICES.map(escapeLogqlRegex).join("|");
  return `{service=~"${services}"} |~ "${ids.map(escapeLogqlRegex).join("|")}"`;
}

const answerSchema = z.object({
  data: z.object({
    result: z.array(z.object({ stream: z.record(z.string(), z.string()), values: z.array(z.tuple([z.string(), z.string()])) })),
  }),
});

/** The newest lines in the range, oldest first. Throws when Loki fails or answers something else. */
export async function queryLokiLines(
  lokiUrl: string,
  userId: string,
  sessionIds: readonly string[],
  range: ServerRange,
  timeoutMs = LOKI_TIMEOUT_MS,
): Promise<LogLine[]> {
  const params = new URLSearchParams({
    query: buildLokiQuery(userId, sessionIds),
    // Loki counts in nanoseconds, more digits than a number holds.
    start: `${range.fromMs}000000`,
    end: `${range.toMs}000000`,
    limit: String(LOKI_LIMIT),
    direction: "backward",
  });
  const res = await fetch(`${lokiUrl.replace(/\/$/, "")}/loki/api/v1/query_range?${params}`, {
    signal: AbortSignal.timeout(timeoutMs),
    cache: "no-store",
  });
  if (!res.ok) throw new Error(`Loki answered ${res.status}`);
  const { data } = await readJsonCapped(res, MAX_LOKI_BYTES, answerSchema);

  return data.result
    .flatMap(({ stream, values }) =>
      values.map(([ns, line]) => ({
        timeMs: Math.floor(Number(ns) / 1e6),
        service: stream.service ?? "unknown",
        // Colour codes go first: the redaction looks for a name right before its value.
        line: redactLine(stripAnsi(line), MAX_LOKI_LINE),
      })),
    )
    .sort((a, b) => b.timeMs - a.timeMs)
    .slice(0, LOKI_LIMIT)
    .reverse();
}
