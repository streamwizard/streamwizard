import { describe, expect, test } from "bun:test";
import { PHOTO_EVENT } from "../waits/waits";
import { NEUTRAL_EVENT_TYPES, NeutralEventSchema } from "../events/types";
import { eventValues } from "../events/member-values";
import { resolveTemplate } from "../variables/resolve";
import { getStep, listSteps, missingProduct, triggersForEvent } from "./registry";
import { visibleFields } from "./types";

const all = listSteps({ includeHidden: true });

describe("step catalog", () => {
  test("type keys are unique and prefixed with their provider", () => {
    expect(new Set(all.map((s) => s.type)).size).toBe(all.length);
    for (const step of all) expect(step.type.startsWith(`${step.provider}.`)).toBe(true);
  });

  test("every panel field is a key of the step's config", () => {
    for (const step of all) {
      const shape = (step.config as unknown as { shape: Record<string, unknown> }).shape;
      for (const field of step.fields) expect(Object.keys(shape)).toContain(field.key);
      if (step.kind === "action") for (const key of step.overlayItemKeys ?? []) expect(Object.keys(shape)).toContain(key);
    }
  });

  test("every trigger's sample is a valid event of its type, and every output resolves on it", () => {
    for (const trigger of listSteps({ kind: "trigger" })) {
      if (trigger.kind !== "trigger") continue;
      const sample = NeutralEventSchema.parse(trigger.sample);
      expect(sample.type).toBe(trigger.event);
      for (const output of trigger.outputs) {
        expect(() => resolveTemplate(`{{ event.${output.key} }}`, { event: eventValues(sample) })).not.toThrow();
      }
    }
  });

  test("every neutral event has a trigger", () => {
    // A photo only moves on the run that asked for it.
    for (const type of NEUTRAL_EVENT_TYPES.filter((one) => one !== PHOTO_EVENT)) expect(triggersForEvent(type).length).toBeGreaterThan(0);
  });

  test("hidden steps stay out of the picker but resolve by type", () => {
    expect(listSteps().some((s) => s.type === "flow.noop")).toBe(false);
    expect(getStep("flow.noop")?.kind).toBe("action");
    expect(getStep("nope.nope")).toBeUndefined();
  });

  test("one command trigger is offered, and the older ones keep working", () => {
    const offered = listSteps({ kind: "trigger" }).map((step) => step.type);
    expect(offered).toContain("command.used");
    for (const older of ["twitch.chat_message", "discord.command_used"]) {
      expect(offered).not.toContain(older);
      expect(getStep(older)?.kind).toBe("trigger");
    }
    const chat = getStep("twitch.chat_message")!;
    const shown = (config: Record<string, unknown>) => visibleFields(chat, config).map((field) => field.key);
    expect(shown({})).toEqual(["who", "cooldown"]);
    // Also while they type another one.
    for (const command of ["!hype", ""]) expect(shown({ command })).toContain("command");
  });
});

test("a person is named as a noun, so the Who picker's \"The …\" reads right", () => {
  for (const step of listSteps({ includeHidden: true })) {
    const outputs = "outputs" in step ? (step.outputs ?? []) : [];
    for (const output of outputs) {
      for (const noun of [output.person, output.discordPerson, output.discordChannel]) if (noun) expect(noun.toLowerCase().startsWith("the ")).toBe(false);
    }
  }
});

test("an id is of one platform: a value never fits a Twitch person and something in Discord at once", () => {
  for (const step of all) {
    for (const output of "outputs" in step ? (step.outputs ?? []) : []) {
      const kinds = [output.person, output.discordPerson, output.discordChannel, output.discordMessage].filter(Boolean);
      expect([step.type, output.key, kinds.length > 1]).toEqual([step.type, output.key, false]);
    }
  }
});

test("every Discord step needs the bot but the webhook one, which works without it", () => {
  const without = listSteps({ provider: "discord", includeHidden: true }).filter((step) => !missingProduct(step, []));
  expect(without.map((step) => step.type)).toEqual(["discord.webhook_post"]);
});

test("a server, channel or role in an event is marked as the streamer's own", () => {
  const unmarked = listSteps({ provider: "discord", kind: "trigger" }).flatMap((step) =>
    step.kind === "trigger" ? step.outputs.filter((output) => /^(server|channel|role)\./.test(output.key) && !output.ownAccount).map((output) => `${step.type} ${output.key}`) : [],
  );
  expect(unmarked).toEqual([]);
});
