import { z } from "zod";
import { redact } from "@repo/schemas/redact";
import { getNodeById } from "@repo/supabase/queries/obs-nodes/nodes";
import { getUserLatestInstance } from "@repo/supabase/queries/obs-nodes/instances";
import type { AdminContext } from "@/lib/auth/admin-context";
import { signAdminNodeToken } from "@/lib/nodes/admin-node-token";
import type { ServerRange } from "@/lib/live-diagnostics/range";

// The Cloud OBS log files of a bundle's user (SWIRL-498 B3), from the node
// that hosts their instance: GET /admin/instances/:id/obs-logs lists the
// newest 10, /obs-logs/:name gives one, already redacted on the node. Both
// with an admin:instances node token for that instance, signed after the
// admin check. The text is redacted again here before it reaches a browser.

/** OBS's own names are "YYYY-MM-DD HH-MM-SS.txt"; the node accepts this shape and nothing else. */
export const OBS_LOG_NAME = /^[\w. -]{1,100}\.txt$/;
/** The node sends at most 10 MiB; anything past this is not ours to pass on. */
const MAX_LOG_BYTES = 10 * 1024 * 1024 + 64 * 1024;
const TIMEOUT_MS = 15_000;

export interface ObsLogFile {
  name: string;
  size_bytes: number;
  modified_ms: number;
}

const listSchema = z.object({
  files: z.array(z.object({ name: z.string().regex(OBS_LOG_NAME), size_bytes: z.number().nonnegative(), modified_ms: z.number() })),
});

/** The start time OBS put in the name (the container runs in UTC), or null. */
export function obsLogStartMs(name: string): number | null {
  const m = name.match(/^(\d{4})-(\d{2})-(\d{2}) (\d{2})-(\d{2})-(\d{2})\.txt$/);
  return m ? Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) : null;
}

/** A log overlaps when it was written to after the range starts and (when its name says) began before it ends. */
export function overlapsRange(file: ObsLogFile, range: ServerRange): boolean {
  const start = obsLogStartMs(file.name);
  return file.modified_ms >= range.fromMs && (start === null || start <= range.toMs);
}

/** The user's instance, the URL of its node and a fresh token for it; null without an instance or node URL. */
async function nodeTarget(ctx: AdminContext, userId: string): Promise<{ base: string; token: string } | null> {
  const instance = await getUserLatestInstance(ctx.adminClient, userId);
  if (!instance) return null;
  const node = await getNodeById(ctx.adminClient, instance.node_id);
  if (!node?.api_url) return null;
  const token = await signAdminNodeToken(ctx.userId, node.id, "admin:instances", instance.id);
  return { base: `${node.api_url.replace(/\/$/, "")}/admin/instances/${instance.id}/obs-logs`, token };
}

/** The user's OBS logs that overlap the range, newest first. Throws on a node failure. */
export async function listObsLogs(ctx: AdminContext, userId: string, range: ServerRange): Promise<ObsLogFile[] | "no_instance"> {
  const target = await nodeTarget(ctx, userId);
  if (!target) return "no_instance";
  const res = await fetch(target.base, { headers: { Authorization: `Bearer ${target.token}` }, signal: AbortSignal.timeout(TIMEOUT_MS), redirect: "error" });
  if (!res.ok) throw new Error(`node answered ${res.status}`);
  const { files } = listSchema.parse(await res.json());
  return files.filter((f) => overlapsRange(f, range)).sort((a, b) => b.modified_ms - a.modified_ms);
}

/** One log, redacted line by line; null when the user has no instance or the node has no such file. */
export async function fetchObsLog(ctx: AdminContext, userId: string, name: string): Promise<string | null> {
  if (!OBS_LOG_NAME.test(name)) return null;
  const target = await nodeTarget(ctx, userId);
  if (!target) return null;
  const res = await fetch(`${target.base}/${encodeURIComponent(name)}`, {
    headers: { Authorization: `Bearer ${target.token}` },
    signal: AbortSignal.timeout(TIMEOUT_MS),
    redirect: "error",
  });
  if (res.status === 404) return null;
  if (!res.ok) throw new Error(`node answered ${res.status}`);
  if (Number(res.headers.get("content-length") ?? 0) > MAX_LOG_BYTES) throw new Error("log too large");
  const text = await res.text();
  if (text.length > MAX_LOG_BYTES) throw new Error("log too large");
  return text.split("\n").map((line) => redact(line)).join("\n");
}
