import { describe, expect, test } from "bun:test";
import { getStep, listSteps } from "@repo/workflows/catalog/registry";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import { filterSteps, groupSteps, hasStep, slotLabel, stepNote } from "./step-sheet";

const actions = listSteps().filter((step) => step.kind !== "trigger");
const chat = { message: "hi", sendAs: "bot" };

describe("groupSteps and filterSteps", () => {
  test("one group per provider, Logic first and the rest in catalog order", () => {
    const groups = groupSteps(actions).map((group) => group.label);
    expect(groups).toEqual(["Logic", "Twitch", "Discord", "StreamWizard", "Cloud OBS", "My phone", "Saved values", "Commands", "Quotes", "Timers", "Viewer queue"]);
    // What starts a workflow has no logic in it, only the schedule.
    expect(groupSteps(listSteps({ kind: "trigger" })).map((group) => group.label)[0]).toBe("Time");
  });

  test("within a provider, steps sit under their category in a fixed order", () => {
    const twitch = groupSteps(actions).find((group) => group.label === "Twitch");
    const categories = twitch?.categories.map((c) => c.category) ?? [];
    expect(categories.slice(0, 3)).toEqual(["Chat", "Stream", "Moderation"]);
    expect(twitch?.categories.find((c) => c.category === "Ads")?.steps.map((s) => s.type)).toEqual(["twitch.run_ad", "twitch.snooze_ad"]);
    expect(filterSteps(actions, "moderation").map((s) => s.type)).toContain("twitch.vip");
  });

  test("Discord has its own group for steps and for triggers, under headings the list knows", () => {
    const discord = (steps: Parameters<typeof groupSteps>[0]) =>
      groupSteps(steps).find((group) => group.provider === "discord")?.categories.map((c) => [c.category, c.steps.map((s) => s.type)]);
    expect(discord(actions)).toEqual([
      // The one that works without the bot, so for everybody.
      [undefined, ["discord.webhook_post"]],
      ["Community", ["discord.give_role", "discord.remove_role"]],
      ["Chat", expect.arrayContaining(["discord.send_message", "discord.create_thread"])],
      ["Schedule", ["discord.create_event"]],
      ["Look up", ["discord.lookup_member", "discord.lookup_twitch"]],
    ]);
    expect(discord(listSteps({ kind: "trigger" }))?.flatMap(([, types]) => types)).toContain("discord.button_clicked");
    expect(filterSteps(actions, "discord role").map((s) => s.type)).toEqual(["discord.give_role", "discord.remove_role", "discord.lookup_member"]);
  });

  test("every word must match the name, description or group", () => {
    expect(filterSteps(actions, "path").map((s) => s.type)).toEqual(expect.arrayContaining(["flow.choose_path", "flow.random_split"]));
    expect(filterSteps(actions, "chat send").map((s) => s.type)).toContain("twitch.send_chat");
    // The group name counts too: "flow" finds Wait, whose own words don't say it.
    expect(filterSteps(actions, "logic").map((s) => s.type)).toContain("flow.wait");
    expect(filterSteps(actions, "  ")).toHaveLength(actions.length);
    expect(filterSteps(actions, "zzz")).toEqual([]);
  });
});

test("slotLabel says where a + is", () => {
  const one = insertStep(definitionWithTrigger("twitch.raid"), { from: "trigger", kind: "next" }, "twitch.send_chat", chat);
  expect(slotLabel(one.definition, { from: "trigger", kind: "next" })).toBe("after the start");
  expect(slotLabel(one.definition, { from: one.nodeId, kind: "next" })).toBe("after Send chat message");
  const cond = insertStep(one.definition, { from: one.nodeId, kind: "next" }, "flow.condition");
  expect(slotLabel(cond.definition, { from: cond.nodeId, kind: "no" })).toBe("on No of Only if");
});

test("a step says when the trigger doesn't fit it", () => {
  const note = (type: string, trigger: string) => stepNote(getStep(type)!, definitionWithTrigger(trigger));
  for (const trigger of ["twitch.chat_message", "command.used"]) expect(note("twitch.delete_message", trigger)).toBeNull();
  expect(note("twitch.delete_message", "twitch.raid")).toBe('Only works when "Someone uses my command" starts the workflow.');
  expect(note("twitch.raid", "twitch.chat_message")).toBeNull();
});

test("an account has the steps of its plan and its products", () => {
  const has = (type: string, products: string[] = [], allowedStepTypes: string[] | null = null) => hasStep(getStep(type)!, { allowedStepTypes, products });
  expect(has("twitch.send_chat")).toBe(true);
  expect(has("twitch.send_chat", [], ["twitch.raid"])).toBe(false);
  // The Discord bot is by invitation. Posting through a webhook isn't.
  expect(has("discord.webhook_post")).toBe(true);
  for (const type of ["discord.send_message", "discord.command_used"]) {
    expect([type, has(type), has(type, ["cloud_obs"]), has(type, ["discord_bot"])]).toEqual([type, false, false, true]);
  }
  for (const type of ["obs.switch_scene", "camera.lost"]) {
    expect([type, has(type), has(type, ["discord_bot"]), has(type, ["cloud_obs"])]).toEqual([type, false, false, true]);
  }
});
