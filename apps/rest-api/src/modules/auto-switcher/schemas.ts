import { z } from "zod";
import { autoSwitcherSwitchReasonSchema } from "@repo/schemas/auto-switcher/auto-switcher";

// Bodies of /internal/auto-switcher/*, sent by the switcher (Rust). Strict:
// an unknown field is a bug on the caller's side, and the OBS command batch
// must never carry an instance id or anything else the route didn't ask for.

const sceneUuid = z.string().min(1).max(200);

/**
 * The node's scene guard (SWIRL-488): switch only while OBS shows one of
 * these scenes (canonical lower-case UUIDs, 1 to 25). A node without the guard drops
 * the field, so an old node switches unguarded.
 */
// The node's own rule (obs-instance-manager UUID_RE): any lower-case
// 8-4-4-4-12 hex id, no version or variant check. z.uuid() is stricter and
// would make a scene with another valid-looking id impossible to leave.
export const SCENE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const onlyIfSceneIn = z.array(z.string().regex(SCENE_UUID_RE)).min(1).max(25);

/**
 * The commands the switcher may run: read the scene, set the
 * scene, find and show or hide the warning source, read the stream status,
 * stop the stream. Each with exactly the params it needs.
 */
export const obsCommandSchema = z.discriminatedUnion("request", [
  z.strictObject({ request: z.literal("GetCurrentProgramScene") }),
  z.strictObject({
    request: z.literal("SetCurrentProgramScene"),
    params: z.strictObject({ sceneUuid }),
    only_if_scene_in: onlyIfSceneIn.optional(),
  }),
  z.strictObject({ request: z.literal("GetSceneItemList"), params: z.strictObject({ sceneUuid }) }),
  z.strictObject({
    request: z.literal("SetSceneItemEnabled"),
    params: z.strictObject({ sceneUuid, sceneItemId: z.number().int().min(0), sceneItemEnabled: z.boolean() }),
  }),
  z.strictObject({ request: z.literal("GetStreamStatus") }),
  z.strictObject({ request: z.literal("StopStream") }),
]);
export type ObsCommand = z.infer<typeof obsCommandSchema>;

export const obsCommandBodySchema = z.strictObject({ commands: z.array(obsCommandSchema).min(1).max(8) });

/**
 * The node's answer per command: `code` is the obs-websocket status when OBS
 * refused (600 = not found, 501 = output not running). `error` "scene_guard":
 * the guard refused, nothing switched, and `current_scene` is what OBS shows
 * (either part may be null); "timeout": OBS did not answer in time and the
 * switch may still land; "skipped": not run.
 */
export const obsCommandResultSchema = z.object({
  ok: z.boolean(),
  response: z.unknown().optional(),
  error: z.string().optional(),
  code: z.number().optional(),
  current_scene: z.object({ uuid: z.string().nullable(), name: z.string().nullable() }).optional(),
});
export type ObsCommandResult = z.infer<typeof obsCommandResultSchema>;

const nullableNumber = z.number().nullable();

/** One confirmed switch. `transition_id` makes a retry (or a duplicate in flight) a no-op. */
export const transitionSchema = z.strictObject({
  // A UUID, not a counter: the engine's own counters restart at 1 after a
  // restart, and a reused id would be dropped as a duplicate.
  transition_id: z.uuid(),
  /** Epoch ms of the switch. */
  at: z.number().int().positive(),
  from_scene: z.string().max(200).nullable(),
  to_scene: z.string().min(1).max(200),
  reason: autoSwitcherSwitchReasonSchema,
  detail: z.string().max(500),
  session_id: z.string().max(200).nullable(),
  label: z.string().max(200).nullable(),
  /** Which chat notice this switch owes, decided by the switcher (all-clear
   *  logic lives there); rest-api still checks the user's chat setting,
   *  template and rate limit. */
  chat_notice: z.enum(["degraded", "offline", "recovered"]).nullable(),
  metrics: z
    .strictObject({
      kbps: nullableNumber,
      rtt_ms: nullableNumber,
      loss_pct: nullableNumber,
      drop_pct: nullableNumber,
      protocol: z.string().max(20).nullable(),
    })
    .nullable(),
});
export type Transition = z.infer<typeof transitionSchema>;

/** Since when the user's stream is gone, as the switcher keeps it over a restart; null: it is not. */
export const outageBodySchema = z.strictObject({
  outage: z
    .strictObject({
      /** Epoch ms. */
      since: z.number().int().positive(),
      camera: z.string().min(1).max(200),
    })
    .nullable(),
});
export type SwitcherOutage = NonNullable<z.infer<typeof outageBodySchema>["outage"]>;

/**
 * A decision of the switcher that is not a confirmed switch (SWIRL-498):
 * "failed" (OBS refused or timed out), "skipped" (wanted but not done:
 * guard, cooldown, manual hold), "dry_run". Best effort, for the staff view.
 */
const decisionText = z.string().max(200).nullish();
/** A decision more than this far from now is a clock or replay bug, not something to plot. */
export const DECISION_AT_WINDOW_MS = 24 * 60 * 60_000;
export const decisionSchema = z.strictObject({
  at: z
    .number()
    .int()
    .refine((at) => Math.abs(at - Date.now()) <= DECISION_AT_WINDOW_MS, "at must be within a day of now"),
  outcome: z.enum(["failed", "skipped", "dry_run"]),
  // An Influx tag: a short code, so the series count stays small.
  reason: z.string().regex(/^[a-z0-9_]{1,40}$/),
  from_scene: decisionText,
  to_scene: decisionText,
  detail: decisionText,
  session_id: decisionText,
  error: decisionText,
});
export type Decision = z.infer<typeof decisionSchema>;
