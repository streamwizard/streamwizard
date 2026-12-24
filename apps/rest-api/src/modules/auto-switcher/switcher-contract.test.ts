import { describe, expect, test } from "bun:test";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { obsCommandAnswerSchema } from "@repo/obs-node-contract/command";
import { autoSwitcherConfigSchema, autoSwitcherStatusSchema } from "@repo/schemas/auto-switcher/auto-switcher";
import { autoSwitcherSceneRefSchema, autoSwitcherSettingsSchema } from "@repo/schemas/auto-switcher/settings";
import {
  IngestStatsPayloadSchema,
  ObsInstanceLifecyclePayloadSchema,
  ObsSceneChangedPayloadSchema,
} from "@repo/schemas/streamwizard-events";
import { consumerMessageSchema, ingestSessionEndedPayloadSchema } from "@repo/schemas/ws-server";
import type { SwitcherConfig } from "./configs";
import { obsCommandBodySchema, outageBodySchema, transitionSchema } from "./schemas";

// The contract with the switcher service (SWIRL-487). That service owns these
// fixtures and parses them with its own code; this folder is a copy, checked
// here with the Zod schemas both sides speak. With SWITCHER_CONTRACT_DIR set to
// the service's fixture folder, the copy must equal the source.

// The fixtures already hold StreamWizard Live samples (protocol "swl"), which
// this ingest does not send yet, so the protocol is any string here.
const statsPayloadSchema = IngestStatsPayloadSchema.extend({ protocol: z.string() });

const here = join(import.meta.dir, "switcher-contract");
const read = (name: string): Record<string, unknown> => JSON.parse(readFileSync(join(here, name), "utf8"));

const sourceDir = process.env.SWITCHER_CONTRACT_DIR;

/** rest-api's SwitcherConfig, strict: a field the switcher does not know is a contract change. */
const switcherConfigSchema: z.ZodType<SwitcherConfig> = z.strictObject({
  user_id: z.uuid(),
  live_scenes: z.array(autoSwitcherSceneRefSchema).max(20),
  low_scene: autoSwitcherSceneRefSchema.nullable(),
  offline_scene: autoSwitcherSceneRefSchema.nullable(),
  preset: z.string(),
  settings: autoSwitcherSettingsSchema,
  pinned_stream_key_id: z.string().nullable(),
  hold: z
    .strictObject({ scene_uuid: z.string(), scene_name: z.string().nullable(), expires_at: z.string().nullable() })
    .nullable(),
  warning_source: z.strictObject({ uuid: z.string().nullable(), name: z.string().nullable() }).nullable(),
  auto_stop_minutes: z.number().int().nullable(),
  outage: z.strictObject({ since: z.number().int(), camera: z.string() }).nullable(),
  updated_at: z.string(),
});

describe("switcher contract fixtures", () => {
  test.skipIf(!sourceDir)("the copy equals the source", () => {
    const source = sourceDir!;
    const names = readdirSync(source).filter((n) => n.endsWith(".json"));
    expect(readdirSync(here).filter((n) => n.endsWith(".json")).sort()).toEqual(names.sort());
    for (const name of names) {
      const ours = readFileSync(join(here, name), "utf8");
      const theirs = readFileSync(join(source, name), "utf8");
      if (ours !== theirs) {
        throw new Error(
          `switcher-contract/${name} differs from the source ${join(source, name)}: copy it over`,
        );
      }
    }
  });

  test("consumer frames: the envelope and each payload", () => {
    const payloads = {
      "streamwizard.ingest_stats": statsPayloadSchema,
      "streamwizard.ingest_stats_now": statsPayloadSchema,
      "streamwizard.ingest_session_ended": ingestSessionEndedPayloadSchema,
      "streamwizard.auto_switcher_config": autoSwitcherConfigSchema.pick({ user_id: true }),
      "streamwizard.obs_scene_changed": ObsSceneChangedPayloadSchema,
      "streamwizard.obs_instance_lifecycle": ObsInstanceLifecyclePayloadSchema,
    } as const;
    const frames = Object.values(read("consumer-frames.json"));
    expect(frames).toHaveLength(6);
    for (const frame of frames) {
      const env = consumerMessageSchema.parse(frame);
      const schema = payloads[env.type as keyof typeof payloads];
      expect(schema).toBeDefined();
      schema.parse(env.payload);
    }
  });

  test("config answers are rest-api's SwitcherConfig", () => {
    const { configs } = z.strictObject({ configs: z.array(z.unknown()) }).parse(read("configs-answer.json"));
    for (const c of configs) switcherConfigSchema.parse(c);
  });

  test("OBS answers pass rest-api with every field the switcher reads", () => {
    const answers = read("obs-answers.json");
    for (const [name, answer] of Object.entries(answers)) {
      if (name.endsWith("_409") || name.endsWith("_503") || name.endsWith("_504")) {
        z.strictObject({ error: z.string() }).parse(answer);
        continue;
      }
      const parsed = obsCommandAnswerSchema.parse(answer);
      // Nothing the switcher reads is dropped on the way (current_scene, code, error).
      expect(parsed).toEqual(answer as typeof parsed);
    }
  });

  test("command bodies, the transition body and the status payloads", () => {
    for (const [name, body] of Object.entries(read("obs-command-bodies.json"))) {
      expect([name, obsCommandBodySchema.safeParse(body).success]).toEqual([name, true]);
    }
    transitionSchema.parse(read("transition.json"));
    outageBodySchema.parse(read("outage.json"));
    for (const [name, status] of Object.entries(read("status.json"))) {
      const parsed = autoSwitcherStatusSchema.safeParse(status);
      expect([name, parsed.success ? "ok" : parsed.error.message]).toEqual([name, "ok"]);
      expect(Object.keys(parsed.data!).sort()).toEqual(Object.keys(status as object).sort());
    }
  });
});
