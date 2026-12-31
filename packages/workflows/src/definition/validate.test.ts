import { describe, expect, test } from "bun:test";
import { listSteps } from "../catalog/registry";
import { eventPerson } from "../events/person";
import { resolveTemplate } from "../variables/resolve";
import { nextNodeId } from "./graph";
import { readDefinition } from "./migrate";
import { type ValidationLimits, validateDefinition } from "./validate";
import { listVariables, pickableVariables, startingPerson, variablesBefore, variablesForField } from "./variables";

const limits = { maxSteps: 20 };

/** Raid → if viewers >= 10 → yes: chat + shoutout / no: chat. */
function raidWelcome() {
  return {
    schemaVersion: 1,
    nodes: [
      { id: "t", type: "twitch.raid", config: {} },
      { id: "c", type: "flow.condition", config: { when: { field: "event.viewers", op: "gte", value: 10 } } },
      { id: "chat-big", type: "twitch.send_chat", config: { message: "Thanks {{ event.from.name }} for {{ event.viewers }}!" } },
      { id: "so", type: "twitch.shoutout", config: { userId: "{{ event.from.id }}" } },
      { id: "chat-small", type: "twitch.send_chat", config: { message: 'Thanks {{ event.from.name | "friend" }}' } },
      { id: "end", type: "flow.end", config: {} },
    ],
    edges: [
      { from: "t", to: "c", kind: "next" },
      { from: "c", to: "chat-big", kind: "yes" },
      { from: "chat-big", to: "so", kind: "next" },
      { from: "so", to: "end", kind: "next" },
      { from: "c", to: "chat-small", kind: "no" },
      { from: "chat-small", to: "end", kind: "next" },
    ],
  };
}

function codes(raw: unknown, l: ValidationLimits = limits) {
  return validateDefinition(raw, l).issues.map((i) => i.code);
}

/** Raid → play a clip → chat. */
function raidClip(clip: Record<string, unknown>, message = "Hi") {
  return {
    schemaVersion: 1,
    nodes: [
      { id: "t", type: "twitch.raid", config: {} },
      { id: "clip", type: "overlay.play_clip", config: { overlayItemId: "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b", ...clip } },
      { id: "chat", type: "twitch.send_chat", config: { message } },
    ],
    edges: [
      { from: "t", to: "clip", kind: "next" },
      { from: "clip", to: "chat", kind: "next" },
    ],
  };
}

describe("a step's own values", () => {
  test("a clip's caption and later steps can use the clip, its other settings can't", () => {
    expect(codes(raidClip({ caption: "{{ steps.clip.title }}" }, "{{ steps.clip.url }} by {{ steps.clip.name }}"))).toEqual([]);
    expect(codes(raidClip({ channelId: "{{ steps.clip.id }}" }))).toEqual(["unknown_variable"]);
    // Not the values of a step after it.
    expect(codes(raidClip({ caption: "{{ steps.chat.messageId }}" }))).toEqual(["unknown_variable"]);
  });

  test("the pickers offer them only for that setting", () => {
    const def = raidClip({}) as Parameters<typeof variablesForField>[0];
    const own = (field: { ownValues?: boolean }) => variablesForField(def, "clip", field).filter((v) => v.nodeId === "clip").length;
    expect(own({ ownValues: true })).toBeGreaterThan(0);
    expect(own({})).toBe(0);
  });
});

describe("validateDefinition", () => {
  test("a valid workflow passes, with defaults applied and the trigger extracted", () => {
    const result = validateDefinition(raidWelcome(), limits);
    expect(result.issues).toEqual([]);
    expect(result.ok).toBe(true);
    expect(result.stepCount).toBe(4);
    expect(result.trigger).toEqual({ nodeId: "t", type: "twitch.raid", event: "stream.raid", config: {} });
    expect(result.definition?.nodes.find((n) => n.id === "chat-big")?.config.sendAs).toBe("bot");
  });

  test("bad shape", () => {
    expect(codes({ schemaVersion: 2, nodes: [], edges: [] })).toEqual(["invalid_shape"]);
  });

  test("exactly one trigger", () => {
    const def = raidWelcome();
    def.nodes.push({ id: "t2", type: "twitch.follow", config: {} });
    expect(codes(def)).toContain("trigger_count");
    const none = raidWelcome();
    none.nodes = none.nodes.filter((n) => n.id !== "t");
    none.edges = none.edges.filter((e) => e.from !== "t");
    expect(codes(none)).toContain("trigger_count");
  });

  test("unknown step, bad config and plan-restricted steps", () => {
    const def = raidWelcome();
    def.nodes.push({ id: "x", type: "twitch.nope", config: {} });
    def.edges.push({ from: "chat-small", to: "x", kind: "next" });
    expect(codes(def)).toContain("unknown_step");
    const bad = raidWelcome();
    (bad.nodes[2] as { config: unknown }).config = { message: "" };
    expect(codes(bad)).toContain("invalid_config");
    expect(codes(raidWelcome(), { maxSteps: 20, allowedStepTypes: ["twitch.raid", "flow.condition", "flow.end", "twitch.send_chat"] })).toContain(
      "step_not_allowed",
    );
  });

  test("conditions need both branches; actions only next", () => {
    const def = raidWelcome();
    def.edges = def.edges.filter((e) => e.kind !== "no");
    expect(codes(def)).toContain("missing_branch");
    const wrong = raidWelcome();
    wrong.edges.push({ from: "so", to: "chat-small", kind: "yes" });
    expect(codes(wrong)).toContain("bad_edge");
    const twice = raidWelcome();
    twice.edges.push({ from: "chat-big", to: "chat-small", kind: "next" });
    expect(codes(twice)).toContain("bad_edge");
  });

  test("no edges into the trigger, no loops, nothing unreachable", () => {
    const back = raidWelcome();
    back.edges = back.edges.filter((e) => !(e.from === "so"));
    back.edges.push({ from: "so", to: "t", kind: "next" });
    expect(codes(back)).toContain("bad_edge");
    const loop = raidWelcome();
    loop.edges = loop.edges.filter((e) => !(e.from === "so"));
    loop.edges.push({ from: "so", to: "c", kind: "next" });
    expect(codes(loop)).toContain("cycle");
    const orphan = raidWelcome();
    orphan.nodes.push({ id: "lonely", type: "flow.noop", config: {} });
    expect(codes(orphan)).toContain("unreachable");
  });

  test("step limit counts every node except the trigger and End", () => {
    expect(codes(raidWelcome(), { maxSteps: 4 })).toEqual([]);
    expect(codes(raidWelcome(), { maxSteps: 3 })).toContain("too_many_steps");
  });

  test("variables must exist: trigger outputs, earlier step outputs, globals", () => {
    const def = raidWelcome();
    (def.nodes[2] as { config: unknown }).config = { message: "Hi {{ event.user.name }}" };
    expect(codes(def)).toContain("unknown_variable");
    const ok = raidWelcome();
    ok.nodes[3] = { id: "so", type: "twitch.send_chat", config: { message: "{{ steps.chat-big.messageId }} {{ global.time }}" } };
    expect(codes(ok)).toEqual([]);
    const cond = raidWelcome();
    (cond.nodes[1] as { config: unknown }).config = { when: { field: "event.bits", op: "gt", value: 1 } };
    expect(codes(cond)).toContain("unknown_variable");
  });

  test("a value must come from a step that runs before: not a later one, itself or the other branch", () => {
    const usingMessageIdOf = (index: number, from: string) => {
      const def = raidWelcome();
      def.nodes[3] = { id: "so", type: "twitch.send_chat", config: { message: "Bye" } };
      (def.nodes[index] as { config: unknown }).config = { message: `{{ steps.${from}.messageId }}` };
      return validateDefinition(def, limits).issues;
    };
    expect(usingMessageIdOf(3, "chat-big")).toEqual([]);
    for (const [index, from] of [[2, "so"], [2, "chat-big"], [4, "chat-big"]] as const) {
      expect(usingMessageIdOf(index, from)).toEqual([
        {
          code: "unknown_variable",
          message: "A value used here comes from a step that doesn't run before this one. Pick another value, or move the step.",
          nodeId: raidWelcome().nodes[index]?.id,
        },
      ]);
    }
  });

  test("a condition and a path only check values from before them", () => {
    const later = { all: [{ field: "steps.chat-big.messageId", op: "exists" }] };
    const cond = raidWelcome();
    (cond.nodes[1] as { config: unknown }).config = { when: later };
    expect(codes(cond)).toEqual(["unknown_variable"]);
    const paths = raidWelcome();
    (paths.nodes[1] as { type: string; config: unknown }).type = "flow.choose_path";
    (paths.nodes[1] as { config: unknown }).config = { paths: [{ id: "p1", name: "Big", when: later }] };
    expect(codes(paths)).toContain("unknown_variable");
  });

  test("a trigger's filter reads its own event, and nothing from the steps", () => {
    const def = raidWelcome();
    (def.nodes[0] as { config: unknown }).config = { filter: { field: "event.viewers", op: "gte", value: 5 } };
    expect(codes(def)).toEqual([]);
    (def.nodes[0] as { config: unknown }).config = { filter: { field: "steps.chat-big.messageId", op: "exists" } };
    expect(codes(def)).toEqual(["unknown_variable"]);
  });

  test("the values of Wait for something can be used on both ways out", () => {
    const def = raidWelcome();
    (def.nodes[1] as { type: string; config: unknown }).type = "flow.wait_for";
    (def.nodes[1] as { config: unknown }).config = { event: "stream.follow", seconds: 60 };
    (def.nodes[2] as { config: unknown }).config = { message: "Thanks {{ steps.c.name }}" };
    (def.nodes[4] as { config: unknown }).config = { message: 'Hi {{ steps.c.name | "you" }}' };
    expect(codes(def)).toEqual([]);
  });

  test("values inside a Discord embed are checked too", () => {
    const def = raidWelcome();
    const webhookUrl = `https://discord.com/api/webhooks/123456789012345678/${"t".repeat(68)}`;
    const embed = (title: string) => ({ title, fields: [] });
    (def.nodes[2] as { type: string; config: unknown }).type = "discord.webhook_post";
    (def.nodes[2] as { config: unknown }).config = { webhookUrl, embed: embed("{{ event.user.name }} raided") };
    expect(codes(def)).toContain("unknown_variable");
    (def.nodes[2] as { config: unknown }).config = { webhookUrl, embed: embed("{{ event.from.name }} raided") };
    expect(codes(def)).toEqual([]);
  });

  test("with a picture prefix, every picture must come from the owner's own media", () => {
    const def = raidWelcome();
    const prefix = "https://cdn.example/assets/user-1/";
    (def.nodes[2] as { type: string; config: unknown }).type = "overlay.show_message";
    const show = (imageUrl: string) => ({ overlayItemId: "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b", text: "Hi", imageUrl, seconds: 8 });
    (def.nodes[2] as { config: unknown }).config = show(`${prefix}a1/cat.png`);
    expect(codes(def, { maxSteps: 20, mediaPrefix: prefix })).not.toContain("foreign_media");
    (def.nodes[2] as { config: unknown }).config = show("https://evil.example/tracker.png");
    expect(codes(def, { maxSteps: 20, mediaPrefix: prefix })).toContain("foreign_media");
    (def.nodes[2] as { config: unknown }).config = show("https://cdn.example/assets/user-2/a1/cat.png");
    expect(codes(def, { maxSteps: 20, mediaPrefix: prefix })).toContain("foreign_media");
    // Without a prefix (the builder's own check) pictures aren't checked.
    expect(codes(def, { maxSteps: 20 })).not.toContain("foreign_media");
  });

  test("a photo of the stream may be the picture of a Discord message, any other value may not", () => {
    const def = raidWelcome();
    const limits = { maxSteps: 20, mediaPrefix: "https://cdn.example/assets/user-1/" };
    const photo = def.nodes[1] as { type: string; config: unknown };
    photo.type = "phone.snapshot";
    photo.config = {};
    for (const edge of def.edges as { kind: string }[]) edge.kind = { yes: "path:done", no: "path:missing" }[edge.kind] ?? edge.kind;
    const post = def.nodes[2] as { type: string; config: unknown };
    post.type = "discord.webhook_post";
    const picture = (imageUrl: string) => ({ webhookUrl: `https://discord.com/api/webhooks/123456789012345678/${"t".repeat(68)}`, embed: { imageUrl, fields: [] } });
    post.config = picture("{{ steps.c.url }}");
    expect(codes(def, limits)).toEqual([]);
    for (const other of ["{{ event.from.name }}", "https://evil.example/{{ steps.c.url }}"]) {
      post.config = picture(other);
      expect(codes(def, limits)).toContain("foreign_media");
    }
  });

  test("sounds and videos must come from the owner's own media too", () => {
    const def = raidWelcome();
    const prefix = "https://cdn.example/assets/user-1/";
    const step = def.nodes[2] as { type: string; config: unknown };
    const overlayItemId = "0f6b7a52-3c1d-4e8f-9a2b-6c5d4e3f2a1b";
    for (const [type, key] of [["overlay.play_sound", "soundUrl"], ["overlay.play_video", "videoUrl"]] as const) {
      step.type = type;
      step.config = { overlayItemId, [key]: `${prefix}a1/horn.mp3` };
      expect(codes(def, { maxSteps: 20, mediaPrefix: prefix })).toEqual([]);
      step.config = { overlayItemId, [key]: "https://evil.example/horn.mp3" };
      expect(codes(def, { maxSteps: 20, mediaPrefix: prefix })).toEqual(["foreign_media"]);
    }
  });

  test("a person field is checked like a template", () => {
    const def = raidWelcome();
    (def.nodes[3] as { config: unknown }).config = { userId: "{{ event.gifter.id }}" };
    expect(codes(def)).toContain("unknown_variable");
  });

  test("the people a person field can pick are the trigger's user ids", () => {
    const people = listVariables(readDefinition(raidWelcome())).filter((v) => v.person);
    expect(people).toEqual([
      { path: "event.from.id", label: "Raider's Twitch id", type: "string", source: "Someone raids me", nodeId: "t", person: "Raider", hidden: true },
    ]);
  });

  test("a step is offered the values of the steps before it, not its own or later ones", () => {
    const def = readDefinition(raidWelcome());
    const paths = (id: string) => variablesBefore(def, id).map((v) => v.path);
    expect(paths("so")).toContain("steps.chat-big.messageId");
    expect(paths("chat-big")).not.toContain("steps.chat-big.messageId");
    expect(paths("chat-small")).not.toContain("steps.chat-big.messageId");
    expect(paths("chat-small")).toContain("event.from.name");
    expect(paths("chat-small")).toContain("global.date");
  });

  test("pickers leave out usernames and ids, but a workflow that uses them still validates", () => {
    const all = listVariables(readDefinition(raidWelcome()));
    const shown = pickableVariables(all).map((v) => v.path);
    expect(shown).toContain("event.from.name");
    expect(shown).not.toContain("event.from.login");
    expect(shown).not.toContain("event.from.id");
    expect(pickableVariables(all, "event.from.login").map((v) => v.path)).toContain("event.from.login");

    const def = raidWelcome();
    (def.nodes[2] as { config: unknown }).config = { message: "Hi {{ event.from.login }} ({{ event.from.id }})" };
    expect(codes(def)).toEqual([]);
  });

  test("readDefinition and nextNodeId", () => {
    const def = readDefinition(raidWelcome());
    expect(nextNodeId(def, "c", "yes")).toBe("chat-big");
    expect(nextNodeId(def, "end", "next")).toBeNull();
    expect(() => readDefinition({ nodes: [] })).toThrow();
  });

  test("channel and viewer values pass in text and checks without being listed; bad keys don't", () => {
    const withText = (message: string) => {
      const raw = raidWelcome();
      raw.nodes = raw.nodes.map((n) => (n.id === "chat-small" ? { ...n, config: { message } } : n));
      return raw;
    };
    expect(codes(withText("Deaths: {{ state.deaths }}, points: {{ viewer.points }}"))).toEqual([]);
    expect(codes(withText("{{ state.Deaths }}"))).toContain("unknown_variable");
    expect(codes(withText("{{ state.deaths.count }}"))).toContain("unknown_variable");
  });

  test("a value that can't be read is refused on save, and doesn't stop a workflow that runs", () => {
    const save: ValidationLimits = { ...limits, refuseUnreadValues: true };
    const chat = raidClip({}, "Thanks {{ event.from.name | someone }}!");
    expect(validateDefinition(chat, save).issues).toEqual([
      {
        code: "unknown_variable",
        message: '"Send chat message": People would see "{{ event.from.name | someone }}" as it\'s typed. Remove it and pick the value from the list.',
        nodeId: "chat",
        field: "message",
      },
    ]);
    expect(codes(chat)).toEqual([]);
    expect(codes(raidClip({}, 'Thanks {{ event.from.name | "someone" }}!'), save)).toEqual([]);
    const embed = { id: "chat", type: "discord.send_message", config: { serverId: "1", channelId: "1", embed: { title: "{{ event.from.name | x }}" } } };
    const discord = { ...chat, nodes: chat.nodes.map((node) => (node.id === "chat" ? embed : node)) };
    expect(validateDefinition(discord, save).issues.map((i) => i.field)).toContain("embed");
  });

  test("known values are offered as variables", () => {
    const def = readDefinition(raidWelcome());
    const paths = listVariables(def, { channel: [{ key: "deaths", type: "number" }], viewer: [{ key: "points", label: "Points", type: "number" }] })
      .filter((v) => v.category === "channel_values" || v.category === "viewer_values")
      .map((v) => [v.path, v.label, v.type]);
    expect(paths).toEqual([
      ["state.deaths", "Deaths", "number"],
      ["viewer.points", "Points", "number"],
    ]);
  });
});

describe("whose value", () => {
  const withStep = (trigger: string, viewerId: string) => ({
    schemaVersion: 1,
    nodes: [
      { id: "t", type: trigger, config: {} },
      { id: "a", type: "state.viewer_update", config: { key: "points", viewerId, action: "add", value: "1" } },
    ],
    edges: [{ from: "t", to: "a", kind: "next" }],
  });
  const codes = (trigger: string, viewerId: string) => validateDefinition(withStep(trigger, viewerId), { maxSteps: 20 }).issues.map((i) => i.code);

  test("left empty is the person who starts it, and must be picked when nobody does", () => {
    expect(codes("twitch.raid", "")).toEqual([]);
    expect(codes("twitch.stream_online", "")).toEqual(["nobody"]);
    expect(codes("twitch.stream_online", "12345")).toEqual([]);
  });

  test("the picker's starting person is the one the engine uses, for every trigger", () => {
    for (const step of listSteps({ kind: "trigger", includeHidden: true })) {
      if (step.kind !== "trigger") continue;
      const starter = startingPerson({ schemaVersion: 1, nodes: [{ id: "t", type: step.type, config: {} }], edges: [] });
      const person = eventPerson(step.sample);
      const picked = starter ? resolveTemplate(`{{ ${starter.path} }}`, { event: step.sample.data as Record<string, unknown> }) : null;
      expect([step.type, picked]).toEqual([step.type, person?.id ?? null]);
    }
  });
});

test("a trigger that needs a product is refused without it, like a step", () => {
  const def = { schemaVersion: 1, nodes: [{ id: "t", type: "camera.lost", config: {} }], edges: [] };
  const limits = { maxSteps: 20, allowedStepTypes: null };
  expect(validateDefinition(def, { ...limits, products: [] }).issues.map((i) => i.message)).toContain('"Connection lost": This step comes with Cloud OBS.');
  expect(validateDefinition(def, { ...limits, products: ["cloud_obs"] }).issues.filter((i) => i.nodeId === "t")).toEqual([]);
});
