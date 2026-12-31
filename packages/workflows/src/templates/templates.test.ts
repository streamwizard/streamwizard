import { describe, expect, test } from "bun:test";
import { type Condition, evaluateCondition } from "../conditions/evaluate";
import { choosePath, type WorkflowPath } from "../conditions/paths";
import { getStep } from "../catalog/registry";
import { valueKey } from "../catalog/state";
import type { WorkflowDefinition } from "../definition/schema";
import { validateDefinition } from "../definition/validate";
import { eventValues } from "../events/member-values";
import { readPath } from "../lib/path";
import { tryItEvent } from "../messages";
import { savedValuesUsed } from "../try-it-preview";
import { resolveTemplate } from "../variables/resolve";
import { READY_MADE, READY_MADE_IDS } from "./ready-made";
import { withDiscord } from "./template";
import { getTemplate, WORKFLOW_TEMPLATES, type WorkflowTemplate } from "./templates";

const PLAYER = "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b";
const CHANNEL = "300000000000000003";
const ME = { id: "111", login: "streamer", name: "Streamer", discord: { server: { id: "111111111111111111", name: "Mine" }, member: { id: "222222222222222222", name: "Me" }, channel: { id: CHANNEL, name: "bots" } } };

/** A template once the streamer has a player and picked their Discord channel. */
const filledIn = (template: WorkflowTemplate): WorkflowDefinition => withDiscord(template.build({ overlayItemId: PLAYER }), { channelId: CHANNEL });

describe("workflow templates", () => {
  test("slugs are unique", () => {
    expect(new Set(WORKFLOW_TEMPLATES.map((t) => t.slug)).size).toBe(WORKFLOW_TEMPLATES.length);
    expect(getTemplate("thank-raiders")?.name).toBe("Thank raiders");
  });

  test("every template is valid once it has a player and a Discord channel", () => {
    for (const template of WORKFLOW_TEMPLATES.filter((t) => !t.needsMedia)) {
      const result = validateDefinition(filledIn(template), { maxSteps: 20 });
      expect({ slug: template.slug, issues: result.issues }).toEqual({ slug: template.slug, issues: [] });
    }
  });

  test("a template lists every saved value its steps use", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const keys = (scope: string) => (template.values ?? []).filter((v) => v.scope === scope).map((v) => valueKey(v.name));
      expect({ slug: template.slug, ...savedValuesUsed(template.build({ overlayItemId: PLAYER })) }).toEqual({
        slug: template.slug,
        channel: keys("channel"),
        viewer: keys("viewer"),
      });
    }
  });

  test("a template has a command exactly when a command starts it", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const trigger = template.build({ overlayItemId: PLAYER }).nodes[0]?.type;
      expect({ slug: template.slug, hasCommand: template.command !== undefined }).toEqual({ slug: template.slug, hasCommand: trigger === "command.used" });
      expect(trigger).not.toBe("twitch.chat_message");
    }
  });

  test("a template with a file to pick says so on that step", () => {
    const withFile = WORKFLOW_TEMPLATES.filter((t) => t.needsMedia);
    expect(withFile.map((t) => t.slug)).toEqual(["channel-point-sound", "discord-sound-button"]);
    for (const template of withFile) {
      const result = validateDefinition(template.build({ overlayItemId: PLAYER }), { maxSteps: 20 });
      expect(result.issues.map((i) => i.nodeId)).toEqual(["sound"]);
      expect(result.issues[0]?.message).toContain("Pick a sound.");
    }
  });

  test("a template that posts in Discord asks for a channel in each of those steps, and holds no Discord ids itself", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const definition = template.build({ overlayItemId: PLAYER });
      const posts = definition.nodes.filter((node) => node.type === "discord.send_message").map((node) => node.id);
      expect({ slug: template.slug, posts: posts.length > 0 }).toEqual({ slug: template.slug, posts: template.needsDiscordChannel === true });
      expect(JSON.stringify(definition)).not.toMatch(/\d{17}/);
      if (template.needsMedia) continue;
      expect(validateDefinition(definition, { maxSteps: 20 }).issues.map((i) => i.nodeId)).toEqual(posts);
    }
  });

  test("the server the streamer picked is where a Discord template starts, and nothing else changes without a pick", () => {
    const SERVER = "300000000000000001";
    for (const template of WORKFLOW_TEMPLATES) {
      const definition = template.build({ overlayItemId: PLAYER });
      expect(withDiscord(definition, {})).toEqual(definition);
      const startsInDiscord = getStep(definition.nodes[0]!.type)!.provider === "discord";
      const { nodes } = withDiscord(definition, { serverId: SERVER });
      const holding = nodes.filter((node) => node.config.serverId === SERVER).map((node) => node.id);
      expect({ slug: template.slug, holding }).toEqual({ slug: template.slug, holding: startsInDiscord ? ["trigger"] : [] });
    }
  });

  test('"Try it" gives every value of the event a template uses', () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const { nodes } = template.build({ overlayItemId: PLAYER });
      const trigger = getStep(nodes[0]!.type);
      if (trigger?.kind !== "trigger") throw new Error(`${template.slug} has no trigger`);
      const event = eventValues(tryItEvent(trigger.sample, nodes[0]!.config, ME));
      const used = [...JSON.stringify(nodes).matchAll(/\bevent\.([A-Za-z.]+)/g)].map(([, path]) => path!);
      const missing = used.filter((path) => (readPath(event, path) ?? "") === "");
      expect({ slug: template.slug, missing }).toEqual({ slug: template.slug, missing: [] });
    }
  });

  test("!so tells chat who they are, and explains itself when there's nobody with that name", () => {
    const { nodes, edges } = getTemplate("shoutout-command")!.build({ overlayItemId: PLAYER });
    const say = (id: string, who: Record<string, unknown>) => resolveTemplate((nodes.find((node) => node.id === id)!.config as { message: string }).message, { event: {}, steps: { who } });
    const link = "https://twitch.tv/pia";
    expect(say("tell", { name: "Pia", lastGame: "Minecraft", channelLink: link })).toBe(`Go check out Pia! | Last seen playing: Minecraft | ${link}`);
    expect(say("tell", { name: "Pia", lastGame: "", channelLink: link })).toBe(`Go check out Pia! | Last seen playing: nothing yet | ${link}`);
    expect(edges.filter((edge) => edge.from === "found").map(({ to, kind }) => ({ to, kind }))).toEqual([
      { to: "tell", kind: "yes" },
      { to: "help", kind: "no" },
    ]);
  });

  test("a new member is only nudged while they are there without a role", () => {
    const { nodes } = getTemplate("discord-help-newcomers")!.build({ overlayItemId: null });
    const { when } = nodes.find((node) => node.id === "no_role")!.config as { when: Condition };
    const nudges = (member: Record<string, unknown>) => evaluateCondition(when, { event: {}, steps: { member } });
    expect([nudges({ name: "Pia", roles: "" }), nudges({ name: "Pia", roles: "Gamer" }), nudges({ name: "", roles: "" }), nudges({})]).toEqual([true, false, false, false]);
  });

  test("without a player, only the overlay steps need a setting", () => {
    for (const template of WORKFLOW_TEMPLATES.filter((t) => !t.needsDiscordChannel)) {
      const def = template.build({ overlayItemId: null });
      const result = validateDefinition(def, { maxSteps: 20 });
      const flagged = result.issues.map((i) => def.nodes.find((n) => n.id === i.nodeId)?.type);
      expect(result.ok).toBe(!template.needsOverlayPlayer);
      for (const type of flagged) expect(type?.startsWith("overlay.")).toBe(true);
    }
  });
});

describe("ready-made commands", () => {
  test("each one is valid as it is, and starts with its command", () => {
    for (const id of READY_MADE_IDS) {
      const { slug, command, build } = READY_MADE[id];
      const definition = build({ overlayItemId: null });
      expect({ id, slug, name: command.name, trigger: definition.nodes[0]?.type }).toEqual({ id, slug: id, name: id, trigger: "command.used" });
      expect({ id, issues: validateDefinition(definition, { maxSteps: 20 }).issues }).toEqual({ id, issues: [] });
    }
  });

  test("!quote says all of it, with the game only when there is one", () => {
    const { nodes } = READY_MADE.quote.build({ overlayItemId: null });
    const { message } = nodes.find((node) => node.id === "done")!.config as { message: string };
    const say = (gameAndDate: string) => resolveTemplate(message, { event: {}, steps: { first: { number: 12, text: "I'm not lost", gameAndDate } } });
    expect(say("Minecraft | 29 Dec 2026")).toBe(`#12: "I'm not lost" | Minecraft | 29 Dec 2026`);
    expect(say("29 Dec 2026")).toBe(`#12: "I'm not lost" | 29 Dec 2026`);
    expect(READY_MADE_IDS.filter((id) => READY_MADE[id].command.onDiscord)).toEqual(["quote"]);
  });

  /** The step a command of several words goes to. */
  const goesTo = (id: "cmd" | "timer" | "setqueue", text: string) => {
    const { nodes, edges } = READY_MADE[id].build({ overlayItemId: null });
    const { paths } = nodes.find((node) => node.type === "flow.choose_path")!.config as { paths: WorkflowPath[] };
    const [firstWord, secondWord = "", afterSecondWord = ""] = text.split(" ");
    const { kind } = choosePath(paths, { event: { firstWord, secondWord, afterSecondWord } });
    return nodes.find((node) => node.id === edges.find((edge) => edge.from === "choose" && edge.kind === kind)?.to);
  };

  test("!cmd takes the path of its first word, and explains itself for any other", () => {
    expect(["add !a hi", "Edit !a hi", "REMOVE !a"].map((text) => goesTo("cmd", text)?.type)).toEqual(["command.add", "command.edit", "command.remove"]);
    for (const text of ["", "add", "add !a", "edit !a", "remove", "rename !a hi"]) expect({ text, to: goesTo("cmd", text)?.type }).toEqual({ text, to: "command.answer" });
  });

  test("!timer switches the one they name, also with a name of more words", () => {
    expect(goesTo("timer", "on Discord")).toMatchObject({ type: "timer.switch", config: { to: "on" } });
    const { config } = goesTo("timer", "OFF Discord link")!;
    expect(config).toMatchObject({ to: "off" });
    const event = { secondWord: "Discord", afterSecondWord: "link" };
    expect(resolveTemplate((config as { name: string }).name, { event })).toBe("Discord link");
    expect(resolveTemplate((config as { name: string }).name, { event: { ...event, afterSecondWord: "" } })).toBe("Discord");
    for (const text of ["", "on", "off", "Discord"]) expect({ text, to: goesTo("timer", text)?.type }).toEqual({ text, to: "command.answer" });
  });

  test("!setqueue does what its first word says, and explains itself for any other", () => {
    expect(["open", "CLOSE now", "empty"].map((text) => goesTo("setqueue", text))).toMatchObject([
      { type: "queue.open", config: { to: "open" } },
      { type: "queue.open", config: { to: "close" } },
      { type: "queue.empty" },
    ]);
    for (const text of ["", "clear"]) expect({ text, to: goesTo("setqueue", text)?.type }).toEqual({ text, to: "command.answer" });
  });
});
