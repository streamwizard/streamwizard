import { z } from "zod";

// POST /obs/instances/:id/command on a node: a batch of obs-websocket requests
// for one Cloud OBS. Nodes update later than our apps, so either side can be
// the older one. That is why a field somebody doesn't know is dropped and never
// refused, and why a new field has to be optional.

/** The only requests a node runs, so the command key can switch scenes but not reconfigure OBS. */
export const OBS_REQUESTS = [
  "SetCurrentProgramScene",
  "GetCurrentProgramScene",
  "GetSceneList",
  "GetSceneItemList",
  "GetGroupSceneItemList",
  "SetSceneItemEnabled",
  "GetStreamStatus",
  "StopStream",
] as const;

/** The most requests in one batch. */
export const MAX_COMMANDS = 10;

/** The longest a node works on a batch, its wait for earlier ones included. `budget_ms` can only shorten it. */
export const NODE_DEADLINE_MS = 5_000;

/**
 * The scenes one command is for: any lower-case 8-4-4-4-12 hex id, without a
 * version or variant check. A stricter one would make a scene with another
 * valid-looking id impossible to leave.
 */
export const sceneGuardSchema = z
  .array(z.string().regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/))
  .min(1)
  .max(25);

export const obsCommandSchema = z.object({
  request: z.enum(OBS_REQUESTS),
  params: z.record(z.string(), z.unknown()).optional(),
  /** Run this command only while one of these scenes is on air. A node that doesn't know the field runs it always. */
  only_if_scene_in: sceneGuardSchema.optional(),
});
export type ObsCommand = z.infer<typeof obsCommandSchema>;

export const obsCommandBodySchema = z.object({
  commands: z.array(obsCommandSchema).min(1).max(MAX_COMMANDS),
  /** How long the caller still waits. After that the node sends nothing more to OBS. */
  budget_ms: z.number().int().min(1).max(60_000).optional(),
});
export type ObsCommandBody = z.infer<typeof obsCommandBodySchema>;

/**
 * The answer to one command. `code` is obs-websocket's status when OBS refused
 * (600 = not found, 501 = output not running). Without a `code`, `error` is one of:
 * - "scene_guard": another scene was on air, so nothing was done. `current_scene`
 *   is what OBS shows; either part is null when OBS didn't say.
 * - "timeout": OBS didn't answer in time and may still have done it.
 * - "skipped": never sent.
 */
export const obsCommandResultSchema = z.object({
  ok: z.boolean(),
  response: z.unknown().optional(),
  error: z.string().optional(),
  code: z.number().optional(),
  current_scene: z.object({ uuid: z.string().nullable(), name: z.string().nullable() }).optional(),
});
export type ObsCommandResult = z.infer<typeof obsCommandResultSchema>;

/** The node's 200 answer: one result per command, in order. */
export const obsCommandAnswerSchema = z.object({ results: z.array(obsCommandResultSchema) });
