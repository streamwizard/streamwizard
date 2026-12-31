import { describe, expect, test } from "bun:test";
import { DEFAULT_BUTTON_LOOK } from "../catalog/button";
import { AudienceSchema } from "../audience/schema";
import { DiscordEmbedSchema } from "../catalog/discord";
import { listSteps } from "../catalog/registry";
import type { FieldDef } from "../catalog/types";
import { insertStep, setIfFails } from "../definition/edit";
import type { WorkflowDefinition } from "../definition/schema";
import { validateDefinition } from "../definition/validate";
import { WORKFLOW_TEMPLATES } from "../templates/templates";
import { allSteps, outlineOf } from "./outline";
import { copyShared, makeShared, productsNeeded, SharedContentSchema } from "./shared-content";

const PLAYER = "11111111-1111-4111-8111-111111111111";
const LIMITS = { maxSteps: 100 };

const DISCORD_ID = "123456789012345678";
/** The ways a text can name something in a Discord server. */
const REFERENCES = [
  `<#${DISCORD_ID}>`,
  `<@${DISCORD_ID}>`,
  `<@&${DISCORD_ID}>`,
  `</vote:${DISCORD_ID}>`,
  `https://discord.com/channels/${DISCORD_ID}/${DISCORD_ID}`,
  `discord.com/channels/${DISCORD_ID}/${DISCORD_ID}`,
  `canary.discord.com/events/${DISCORD_ID}/${DISCORD_ID}`,
];

/** A trigger with one step after it. */
function oneStep(type: string, config: Record<string, unknown>, trigger = "twitch.raid", triggerConfig: Record<string, unknown> = {}): WorkflowDefinition {
  return {
    schemaVersion: 1,
    timeZone: "Europe/Amsterdam",
    nodes: [
      { id: "t", type: trigger, config: triggerConfig },
      { id: "s", type, config },
    ],
    edges: [{ from: "t", to: "s", kind: "next" }],
  };
}

const configOf = (def: WorkflowDefinition, id = "s") => def.nodes.find((node) => node.id === id)?.config;

/** Something in every text a setting can hold, so it's easy to find back. */
function marked(field: FieldDef): unknown {
  const mark = `MARK-${field.key}`;
  switch (field.input) {
    case "discord_embed":
      return DiscordEmbedSchema.parse({
        title: `${mark}-title`,
        url: `${mark}-url`,
        description: `${mark}-text`,
        authorName: `${mark}-author`,
        footer: `${mark}-footer`,
        authorIconUrl: "PRIVATE-icon",
        thumbnailUrl: "PRIVATE-thumb",
        imageUrl: "PRIVATE-image",
        fields: [{ name: `${mark}-name`, value: `${mark}-value`, inline: false }],
      });
    case "audience":
      return AudienceSchema.parse({ allowUsers: [{ id: "1", login: "PRIVATE-allowed" }], blockUsers: [{ id: "2", login: "PRIVATE-blocked" }] });
    case "condition":
      return { all: [{ field: "event.viewers", op: "gte", value: mark }, { not: { field: "event.from.name", op: "eq", value: "PRIVATE-person" } }] };
    case "paths":
      return [{ id: "p1", name: `${mark}-path`, when: { any: [{ field: "event.from.login", op: "in", value: ["PRIVATE-person"] }] } }];
    case "random_paths":
      return [{ id: "p1", name: `${mark}-a`, weight: 1 }, { id: "p2", name: `${mark}-b`, weight: 1 }];
    case "choices":
      return [`${mark}-1`, `${mark}-2`];
    case "button_look":
      return DEFAULT_BUTTON_LOOK;
    case "discord_answers":
      return [{ text: `${mark}-1`, emoji: "🔥" }, { text: `${mark}-2`, emoji: `<:PRIVATE:${DISCORD_ID}>` }];
    case "schedule":
      return { days: [1], time: "20:00", timeZone: "PRIVATE/Zone" };
    case "discord_buttons":
      return [{ id: "PRIVATE-id", label: `${mark}-label`, name: `${mark}-name`, style: "primary" }];
    case "number":
    case "duration_seconds":
      return 12345;
    case "boolean":
      return true;
    case "cooldown":
      return { globalSeconds: 30, userSeconds: 0 };
    case "text":
    case "template":
    case "select":
      return field.secret || field.ownAccount || field.twitchLookup === "channel" ? `PRIVATE-${field.key}` : mark;
    // A saved value goes by its name, which the copy needs to make its own.
    case "state_key":
    case "viewer_state_key":
      return mark;
    default:
      return `PRIVATE-${field.key}`;
  }
}

describe("makeShared, for every step there is", () => {
  for (const step of listSteps()) {
    test(step.type, () => {
      const config = Object.fromEntries(step.fields.map((field) => [field.key, marked(field)]));
      const def: WorkflowDefinition = step.kind === "trigger" ? { schemaVersion: 1, timeZone: "PRIVATE/Zone", nodes: [{ id: "t", type: step.type, config }], edges: [] } : oneStep(step.type, config);
      const content = makeShared({ ...def, nodes: def.nodes.map((node) => ({ ...node, config: { ...node.config, unknownSetting: "PRIVATE-unknown" } })) });
      const shared = JSON.stringify(content);
      expect(shared).not.toContain("PRIVATE");

      // Whatever is shared can be read in the outline.
      const seen = JSON.stringify(outlineOf(content));
      for (const text of shared.match(/MARK-[A-Za-z0-9_-]+/g) ?? []) expect(seen).toContain(text);
      expect(SharedContentSchema.safeParse(content).success).toBe(true);

      // Wherever a text goes, what it names in the maker's Discord server doesn't go with it.
      for (const reference of REFERENCES) {
        const naming = JSON.parse(JSON.stringify(def).replaceAll("MARK-", `${reference} MARK-`)) as WorkflowDefinition;
        expect(JSON.stringify(makeShared(naming))).not.toContain(DISCORD_ID);
      }
    });
  }
});

describe("makeShared", () => {
  test("says which settings were left out, and a setting nobody can see now isn't shared", () => {
    const { definition, leftOut } = makeShared(oneStep("overlay.play_sound", { overlayItemId: PLAYER, soundUrl: "https://cdn/x.mp3", volume: 50 }));
    expect(configOf(definition)).toEqual({ volume: 50 });
    expect(leftOut).toEqual([
      { nodeId: "s", field: "overlayItemId" },
      { nodeId: "s", field: "soundUrl" },
    ]);
    // "command" only shows when it waits for a chat message.
    const hidden = makeShared(oneStep("flow.wait_for", { event: "stream.follow", who: "same", command: "!secret", seconds: 60 }));
    expect(JSON.stringify(hidden)).not.toContain("!secret");
  });

  test("a person or channel from the event stays, one typed in goes", () => {
    const fromEvent = makeShared(oneStep("twitch.start_raid", { to: "{{ event.from.login }}" }));
    expect(configOf(fromEvent.definition)).toEqual({ to: "{{ event.from.login }}" });
    expect(fromEvent.leftOut).toEqual([]);
    expect(makeShared(oneStep("twitch.start_raid", { to: "a_friend" })).leftOut).toEqual([{ nodeId: "s", field: "to" }]);
    expect(makeShared(oneStep("twitch.shoutout", { userId: "12345" })).leftOut).toEqual([{ nodeId: "s", field: "userId" }]);
  });

  test("a check loses the names in it, not the check, so the copy can't be switched on with a hole in it", () => {
    const def = oneStep("flow.condition", { when: { all: [{ field: "event.viewers", op: "gte", value: 10 }, { field: "event.from.name", op: "neq", value: "someone" }] } });
    const content = makeShared(def);
    expect(configOf(content.definition)?.when).toEqual({ all: [{ field: "event.viewers", op: "gte", value: 10 }, { field: "event.from.name", op: "neq" }] });
    expect(validateDefinition(content.definition, LIMITS).issues.map((issue) => issue.code)).toContain("unfinished_check");
  });
});

describe("a workflow for a Discord server", () => {
  const ID = "123456789012345678";
  const send = (config: Record<string, unknown>) => ({ text: "Hi", embed: null, buttons: [], ping: "", ...config });

  test("no server, channel, role or person id is shared, and each is something to pick", () => {
    const def: WorkflowDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "discord.button_clicked", config: { buttonName: "join", serverId: ID } },
        { id: "m", type: "discord.send_message", config: send({ channelId: ID, ping: ID }) },
        { id: "r", type: "discord.give_role", config: { personFrom: "discord", memberId: ID, userId: "", roleId: ID, days: 0, notLinked: "skip" } },
      ],
      edges: [
        { from: "t", to: "m", kind: "next" },
        { from: "m", to: "r", kind: "next" },
      ],
    };
    const content = makeShared(def);
    expect(JSON.stringify(content)).not.toContain(ID);
    expect(outlineOf(content).map((step) => step.toFillIn)).toEqual([["Server"], ["Channel", "Who gets a ping"], ["Who", "Role"]]);
  });

  test("a forum post keeps its texts, not its forum and tags; a post without tags leaves none to fill in", () => {
    const post = (tagIds: string[]) => makeShared(oneStep("discord.create_forum_post", send({ channelId: ID, title: "Live now", tagIds })));
    const content = post([ID]);
    expect(JSON.stringify(content)).not.toContain(ID);
    expect(configOf(content.definition)).toMatchObject({ title: "Live now", text: "Hi" });
    expect(outlineOf(content)[1]?.toFillIn).toEqual(["Forum", "Tags"]);
    expect(outlineOf(post([]))[1]?.toFillIn).toEqual(["Forum"]);
  });

  test("a channel, person, message or ping from the workflow stays, and the outline says which", () => {
    const def: WorkflowDefinition = {
      schemaVersion: 1,
      nodes: [
        { id: "t", type: "discord.command_used", config: { commandName: "vote", description: "Vote" } },
        { id: "m", type: "discord.send_message", config: send({ channelId: "{{ event.channel.id }}", ping: "{{ event.member.id }}" }) },
        { id: "d", type: "discord.delete_message", config: { messageId: "{{ steps.m.messageId }}" } },
      ],
      edges: [
        { from: "t", to: "m", kind: "next" },
        { from: "m", to: "d", kind: "next" },
      ],
    };
    const content = makeShared(def);
    expect(content.leftOut).toEqual([]);
    const [, message, gone] = outlineOf(content);
    expect(message?.settings).toEqual([
      { label: "Channel", value: "Channel of the command" },
      { label: "Message", value: "Hi" },
      { label: "Who gets a ping", value: "Member" },
    ]);
    expect(gone?.settings).toEqual([{ label: "Message", value: 'The message from "Send a Discord message"' }]);
  });

  test("a check on the maker's server, channel, role or a member loses what it compares with", () => {
    const fields = ["event.server.name", "event.role.id", "event.member.name", "event.member.roles"];
    const def = oneStep("flow.condition", { when: { all: fields.map((field) => ({ field, op: "eq", value: "PRIVATE" })) } }, "discord.role_gained", { roleId: ID });
    const content = makeShared(def);
    expect(JSON.stringify(content)).not.toContain("PRIVATE");
    expect(configOf(content.definition)?.when).toEqual({ all: fields.map((field) => ({ field, op: "eq" })) });
  });

  test("a text loses the channels, roles, people and links in it, and says so", () => {
    const text = `Go to <#${ID}> with <@&${ID}> and <@${ID}>, see https://discord.com/channels/${ID}/${ID}/${ID} now`;
    const content = makeShared(oneStep("twitch.send_chat", { message: text, sendAs: "bot" }));
    expect(JSON.stringify(content)).not.toContain(ID);
    expect(configOf(content.definition)?.message).toBe("Go to  with  and , see  now");
    expect(outlineOf(content)[1]?.toFillIn).toEqual(['Channels and people in "Message"']);
    const named = oneStep("flow.noop", {});
    const { definition } = makeShared({ ...named, nodes: named.nodes.map((node) => ({ ...node, label: node.id === "s" ? `Vote in <#${ID}>` : `<#${ID}>` })) });
    expect(definition.nodes.map((node) => node.label)).toEqual([undefined, "Vote in"]);
    // An invite is made to be shared.
    expect(makeShared(oneStep("twitch.send_chat", { message: "https://discord.gg/abc", sendAs: "bot" })).leftOut).toEqual([]);
  });

  test("a long text is cleaned in one pass", () => {
    const text = "a".repeat(150_000);
    const start = performance.now();
    const shared = makeShared(oneStep("twitch.send_chat", { message: text, sendAs: "bot" }));
    expect(performance.now() - start).toBeLessThan(500);
    expect(configOf(shared.definition)?.message === text).toBe(true);
  });
});

describe("copyShared", () => {
  const own = { timeZone: "America/New_York", overlayPlayerId: PLAYER };

  test("every starter workflow survives being shared and copied, with only the left out settings to fill in", () => {
    for (const template of WORKFLOW_TEMPLATES) {
      const original = validateDefinition(template.build({ overlayItemId: PLAYER }), LIMITS).definition as WorkflowDefinition;
      const content = SharedContentSchema.parse(JSON.parse(JSON.stringify(makeShared(original))));
      const copy = validateDefinition(copyShared(content, own), LIMITS);
      const open = new Set(content.leftOut.map((item) => item.nodeId));
      expect(copy.trigger).not.toBeNull();
      const asksForMore = template.needsMedia || template.needsDiscordChannel;
      for (const issue of copy.issues.filter((i) => !(asksForMore && i.code === "invalid_config"))) expect(open.has(issue.nodeId ?? "")).toBe(true);
      if (!asksForMore) expect({ ...copy.definition, timeZone: undefined }).toEqual({ ...original, timeZone: undefined });
    }
  });

  test("uses the new owner's timezone, also in the schedule", () => {
    const schedule = { days: [1], time: "20:00", timeZone: "Europe/Amsterdam" };
    const copy = copyShared(makeShared(oneStep("flow.wait", { seconds: 5 }, "flow.schedule", { schedule })), own);
    expect(copy.timeZone).toBe("America/New_York");
    expect(configOf(copy, "t")).toEqual({ schedule: { ...schedule, timeZone: "America/New_York" } });
  });

  test("without a Workflow player the setting stays open", () => {
    const content = makeShared(oneStep("overlay.show_message", { overlayItemId: PLAYER, text: "Hi", seconds: 5 }));
    expect(configOf(copyShared(content, { ...own, overlayPlayerId: null }))).toEqual({ text: "Hi", seconds: 5 });
  });
});

test("productsNeeded names each paid product once", () => {
  expect(productsNeeded(oneStep("obs.switch_scene", {}, "camera.lost"))).toEqual(["cloud_obs"]);
  expect(productsNeeded(oneStep("flow.wait", { seconds: 5 }))).toEqual([]);
  expect(productsNeeded(oneStep("discord.webhook_post", {}))).toEqual([]);
  expect(productsNeeded(oneStep("discord.delete_message", {}, "discord.member_joined"))).toEqual(["discord_bot"]);
  // Not the step's own: only waiting for a button press needs the bot.
  expect(productsNeeded(oneStep("flow.wait_for", { event: "discord.button_clicked" }))).toEqual(["discord_bot"]);
  expect(productsNeeded(oneStep("flow.wait_for", { event: "stream.follow" }))).toEqual([]);
});

test("a setting that picks a person says who", () => {
  const outline = outlineOf(makeShared(oneStep("twitch.shoutout", { userId: "{{ event.from.id }}" })));
  expect(outline[1]?.settings).toEqual([{ label: "Who", value: "Raider" }]);
});

test("what happens when a step fails is shared and shown", () => {
  const def = oneStep("twitch.shoutout", { userId: "{{ event.from.id }}" });
  const outline = outlineOf(makeShared({ ...def, nodes: def.nodes.map((n) => (n.type === "twitch.shoutout" ? { ...n, ifFails: "go_on" as const } : n)) }));
  expect(outline[1]?.settings.at(-1)).toEqual({ label: "If this step fails", value: "Go on with the next step" });
});

test("a step that goes another way when it doesn't work is shared with both its ways", () => {
  const def = setIfFails(oneStep("twitch.create_clip", {}), "s", "other_way");
  const { definition } = insertStep(def, { from: "s", kind: "failed" }, "twitch.marker");
  const [, clip] = outlineOf(makeShared(definition));
  expect(clip?.branches.map((way) => [way.label, way.steps.map((s) => s.label)])).toEqual([
    ["It worked", []],
    ["It didn't work", ["Add stream marker"]],
  ]);
});

test("the outline reads in plain words, with each way out under its step", () => {
  const def: WorkflowDefinition = {
    schemaVersion: 1,
    nodes: [
      { id: "t", type: "twitch.raid", config: {} },
      { id: "c", type: "flow.condition", config: { when: { any: [{ field: "event.viewers", op: "gte", value: 10 }, { field: "event.from.name", op: "eq" }] } }, label: "Big raid?" },
      { id: "m", type: "twitch.send_chat", config: { message: 'Hi {{ event.from.name | "you" }}!', sendAs: "bot" } },
      { id: "e", type: "flow.end", config: {} },
    ],
    edges: [
      { from: "t", to: "c", kind: "next" },
      { from: "c", to: "m", kind: "yes" },
      { from: "c", to: "e", kind: "no" },
    ],
  };
  const outline = outlineOf({ definition: def, leftOut: [{ nodeId: "c", field: "when" }] });
  expect(outline.map((step) => step.id)).toEqual(["t", "c"]);
  const check = outline[1];
  expect(check).toMatchObject({ name: "Big raid?", toFillIn: ["The names it checks for"] });
  expect(check?.settings[0]?.value).toMatch(/^.+ is at least 10 or .+ is \(your choice\)$/);
  expect(check?.branches.map((branch) => [branch.label, branch.steps.length])).toEqual([["Yes", 1], ["No", 0]]);
  expect(allSteps(outline)[2]?.settings[0]?.value).toMatch(/^Hi \[.+, or "you"\]!$/);
});
