import { z } from "zod";
import { getUserLatestInstance } from "@repo/supabase/queries/obs-nodes/instances";
import { getNodeById } from "@repo/supabase/queries/obs-nodes/nodes";
import type { AdminContext } from "@/lib/auth/admin-context";
import type { ServerRange } from "@/lib/live-diagnostics/range";
import { readJsonCapped, readTextCapped } from "@/lib/live-diagnostics/read-capped";
import { redactLines } from "@/lib/live-diagnostics/view-text";
import { signAdminNodeToken } from "@/lib/nodes/admin-node-token";

// The Cloud OBS log files of a bundle's user, from the node that hosts their
// instance: GET /admin/instances/:id/obs-logs lists the newest 10,
// /obs-logs/:name gives one, already redacted on the node. Both with an
// admin:instances node token for that instance, so call these inside logged().
// A node manager without these routes answers 404 to the list.

/** OBS's own names are "YYYY-MM-DD HH-MM-SS.txt"; the node accepts this shape and nothing else. */
export const OBS_LOG_NAME = /^[\w. -]{1,100}\.txt$/;
/** The node sends at most 10 MiB (with a "# cut" line when it left the older part out); past this we stop reading. */
export const MAX_LOG_BYTES = 10 * 1024 * 1024 + 64 * 1024;
const MAX_LIST_BYTES = 64 * 1024;
export const OBS_TIMEOUT_MS = 15_000;

export interface ObsLogFile {
  name: string;
  size_bytes: number;
  modified_ms: number;
}

/** "no_instance": the user has no Cloud OBS. "not_available": their node doesn't share its logs. */
export type ObsLogList = ObsLogFile[] | "no_instance" | "not_available";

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

/** The node's answer about the user's instance, or null when they have none. Throws when the node fails. */
async function askNode(ctx: AdminContext, userId: string, path: string, timeoutMs: number): Promise<Response | null> {
  const instance = await getUserLatestInstance(ctx.adminClient, userId);
  if (!instance) return null;
  // An instance whose node can't be found is a failure, not "no Cloud OBS".
  const node = await getNodeById(ctx.adminClient, instance.node_id);
  if (!node?.api_url) throw new Error("the instance's node has no API URL");
  const token = await signAdminNodeToken(ctx.userId, node.id, "admin:instances", instance.id);
  const res = await fetch(`${node.api_url.replace(/\/$/, "")}/admin/instances/${instance.id}${path}`, {
    headers: { Authorization: `Bearer ${token}` },
    signal: AbortSignal.timeout(timeoutMs),
    redirect: "error",
  });
  if (!res.ok && res.status !== 404) throw new Error(`node answered ${res.status}`);
  return res;
}

/** The user's OBS logs that overlap the range, newest first. Throws when the node fails. */
export async function listObsLogs(ctx: AdminContext, userId: string, range: ServerRange, timeoutMs = OBS_TIMEOUT_MS): Promise<ObsLogList> {
  const res = await askNode(ctx, userId, "/obs-logs", timeoutMs);
  if (!res) return "no_instance";
  if (res.status === 404) return "not_available";
  const { files } = await readJsonCapped(res, MAX_LIST_BYTES, listSchema);
  return files.filter((file) => overlapsRange(file, range)).sort((a, b) => b.modified_ms - a.modified_ms);
}

/** One log, redacted line by line; null when the user has no instance or the node has no such file. */
export async function fetchObsLog(ctx: AdminContext, userId: string, name: string, timeoutMs = OBS_TIMEOUT_MS): Promise<string | null> {
  if (!OBS_LOG_NAME.test(name)) return null;
  const res = await askNode(ctx, userId, `/obs-logs/${encodeURIComponent(name)}`, timeoutMs);
  if (!res || res.status === 404) return null;
  return redactLines(await readTextCapped(res, MAX_LOG_BYTES));
}
