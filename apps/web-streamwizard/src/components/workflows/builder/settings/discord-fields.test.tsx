import { afterEach, describe, expect, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import { renderToStaticMarkup } from "react-dom/server";
import type { CommandUsage, DiscordOptions, DiscordServerChoices, ForumChoice } from "@/lib/workflows/discord-choices";
import { stepIssues } from "@/lib/workflows/step-issues";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { type BuilderOptions, BuilderOptionsContext } from "../builder-options";
import { BuilderStatusContext } from "../builder-status";
import { SettingsPanel } from "./settings-panel";

// What the settings panel shows of the streamer's Discord: with one server and
// with more, with a channel that's gone, and while Discord doesn't answer.

const CHANNEL = "100000000000000101";
const home: DiscordServerChoices = {
  id: "100000000000009001",
  name: "Home",
  channels: [{ id: CHANNEL, name: "#general", category: null, isAnnouncement: false }],
  forums: [],
  voices: [],
  roles: [],
  problem: null,
};
const second: DiscordServerChoices = { ...home, id: "100000000000009002", name: "Second", channels: [] };

/** A promise React can read straight away. */
const known = <T,>(value: T) => Object.assign(Promise.resolve(value), { status: "fulfilled" as const, value });
const discord = (...servers: DiscordServerChoices[]): DiscordOptions => ({ servers: servers.map(({ id, name }) => ({ id, name })), choices: known(servers) });

// Rendering on the server reads the store's initial state.
const initial = useWorkflowBuilderStore.getInitialState();
const { definition: noDefinition, selectedId: nothing } = initial;
afterEach(() => void Object.assign(initial, { definition: noDefinition, selectedId: nothing }));

type Drawn = { definition: WorkflowDefinition; nodeId: string };

type Around = { products?: string[]; problem?: { field: string; message: string }; commands?: CommandUsage | null; enabled?: boolean };

function panel({ definition, nodeId }: Drawn, options: DiscordOptions, { products = ["discord_bot"], problem, commands = null, enabled = false }: Around = {}): string {
  Object.assign(initial, { definition, selectedId: nodeId });
  const value: BuilderOptions = { elements: [], overlays: [], rewards: null, plan: { allowedStepTypes: null, products }, discord: options, commands, startedBy: { workflowId: "", isSaved: true, commands: [], bot: "none", granted: null }, readyMade: null, values: { channel: [], viewer: [] } };
  const issuesByNode = stepIssues(problem ? [{ code: "invalid_config", nodeId, ...problem }] : []);
  return renderToStaticMarkup(
    <BuilderOptionsContext.Provider value={value}>
      <BuilderStatusContext.Provider value={{ enabled, issuesByNode, missingScopeNodes: new Set(), outcomes: new Map() }}>
        <SettingsPanel />
      </BuilderStatusContext.Provider>
    </BuilderOptionsContext.Provider>,
  );
}

const START = { from: "trigger", kind: "next" } as const;
const post = (channelId: string, trigger = "twitch.raid"): Drawn => insertStep(definitionWithTrigger(trigger), START, "discord.send_message", { channelId, text: "Hi" });
const joined = (serverId: string): Drawn => ({ definition: definitionWithTrigger("discord.member_joined", { serverId }), nodeId: "trigger" });

describe("the server", () => {
  test("is only asked with more than one", () => {
    expect(panel(joined(""), discord(home))).not.toContain(">Server<");
    expect(panel(joined(""), discord(home, second))).toContain("All my servers");
  });

  test("shows with one when the step is set to one that's gone", () => {
    const html = panel(joined("100000000000009999"), discord(home));
    expect(html).toContain("Server not found");
    expect(html).toContain("stays set until you pick another one");
  });
});

describe("a channel", () => {
  test("shows by its name", () => {
    expect(panel(post(CHANNEL), discord(home))).toContain("#general");
  });

  test("only asks about the servers that follow it when it's an announcement channel", () => {
    const NEWS = "100000000000000102";
    const server = { ...home, channels: [...home.channels, { id: NEWS, name: "#news", category: null, isAnnouncement: true }] };
    expect(panel(post(CHANNEL), discord(server))).not.toContain("servers that follow this channel");
    expect(panel(post(NEWS), discord(server))).toContain("Also send to servers that follow this channel");
    expect(panel(post(NEWS), { servers: [home], choices: new Promise(() => {}) })).not.toContain("servers that follow this channel");
  });

  test("that's gone stays set and says so", () => {
    const html = panel(post("100000000000000999"), discord(home));
    expect(html).toContain("Hidden or deleted channel");
    expect(html).toContain("stays set until you pick another one");
  });

  test("is still set while Discord doesn't answer", () => {
    const html = panel(post(CHANNEL), discord({ ...home, channels: [], problem: "Discord didn't answer." }));
    expect(html).toContain("Your saved channel");
    expect(html).toContain("Discord didn&#x27;t answer.");
    expect(html).not.toContain("Hidden or deleted");
  });

  test("shows as saved while the lists are on their way, and when our own list didn't load", () => {
    expect(panel(post(CHANNEL), { servers: [home], choices: new Promise(() => {}) })).toContain("Asking Discord for your channels");
    expect(panel(post(CHANNEL), { servers: null, choices: known([]) })).toContain("What you picked is still set.");
  });

  test("can be the one of the command that started it", () => {
    expect(panel(post("{{event.channel.id}}", "discord.command_used"), discord(home))).toContain("Channel of the command");
    expect(panel(post("{{ event.channel.id }}"), discord(home))).toContain("Not a value from this workflow");
  });

  test("without a server it says where to add the bot, and without an invite that it's invite only", () => {
    expect(panel(post(""), discord())).toContain('href="/dashboard/discord"');
    const without = panel(post(""), discord(), { products: [] });
    expect(without).toContain("invite only");
    expect(without).not.toContain('href="/dashboard/discord"');
  });
});

describe("a check on someone's roles", () => {
  const VIP = "100000000000000201";
  const withRole = { ...home, roles: [{ id: VIP, name: "VIP" }] } as DiscordServerChoices;
  const onlyIf = (value: string) => insertStep(definitionWithTrigger("discord.member_joined"), START, "flow.condition", { when: { all: [{ field: "event.member.roles", op: "contains", value }] } });

  test("is picked by name, in words that are about a role", () => {
    const html = panel(onlyIf(VIP), discord(withRole));
    expect(html).toContain("has the role");
    expect(html).toContain("VIP");
    expect(html).not.toContain(VIP);
    expect(panel(onlyIf(""), discord(withRole))).toContain("Pick a role");
  });

  test("a deleted role stays set and says so", () => {
    expect(panel(onlyIf("100000000000000299"), discord(withRole))).toContain("Deleted role");
  });
});

describe("a forum post", () => {
  const FORUM = "100000000000000301";
  const LIVE = { id: "400000000000000001", name: "Live", moderated: false };
  const NEWS = { id: "400000000000000002", name: "News", moderated: true };
  const withForum = (over: Partial<ForumChoice> = {}) => ({ ...home, forums: [{ id: FORUM, name: "ideas", category: null, tags: [LIVE, NEWS], needsTag: false, ...over }] });
  const forumPost = (tagIds: string[] = [], channelId = FORUM) => insertStep(definitionWithTrigger("twitch.raid"), START, "discord.create_forum_post", { channelId, title: "Hi", tagIds, text: "Hi" });

  test("shows the forum and its tags, and the picked ones as picked", () => {
    const html = panel(forumPost([LIVE.id]), discord(withForum()));
    expect(html).toContain("ideas");
    expect(html).toMatch(/aria-pressed="true"[^>]*>Live</);
    expect(html).toMatch(/aria-pressed="false"[^>]*>News</);
  });

  test("asks for a forum before its tags", () => {
    expect(panel(forumPost([], ""), discord(withForum()))).toContain("Pick a forum first");
  });

  test("says when the forum has no tags, needs one, or has one only moderators can use", () => {
    expect(panel(forumPost(), discord(withForum({ tags: [] })))).toContain("This forum has no tags");
    expect(panel(forumPost(), discord(withForum({ needsTag: true })))).toContain("Every post in this forum needs a tag");
    expect(panel(forumPost([LIVE.id]), discord(withForum({ needsTag: true })))).not.toContain("needs a tag");
    expect(panel(forumPost([NEWS.id]), discord(withForum()))).toContain("Only moderators can use News");
  });

  test("a deleted tag can be taken away, and one we can't look up is still set", () => {
    expect(panel(forumPost(["400000000000000009"]), discord(withForum()))).toContain("Take away the deleted tag");
    const silent = panel(forumPost([LIVE.id]), discord({ ...withForum(), forums: [], problem: "Discord didn't answer." }));
    expect(silent).toContain("What you picked is still set");
    expect(silent).not.toContain("deleted tag");
  });

  test("a server without a forum says what to do", () => {
    expect(panel(forumPost([], ""), discord(home))).toContain("sees no forum channel");
  });
});

describe("how many slash commands are in use", () => {
  const command: Drawn = { definition: definitionWithTrigger("discord.command_used", { commandName: "vote", description: "Vote" }), nodeId: "trigger" };

  test("counts the others, and this one once it is on", () => {
    expect(panel(command, discord(home), { commands: { others: ["clip"], max: 5 } })).toContain("1 of 5 slash commands in use. This one counts once the workflow is on.");
    expect(panel(command, discord(home), { commands: { others: ["clip"], max: 5 }, enabled: true })).toContain("2 of 5 slash commands in use.");
  });

  test("says which ones there are and what to do when it is full", () => {
    const html = panel(command, discord(home), { commands: { others: ["clip", "song"], max: 2 } });
    expect(html).toContain("2 of 2 slash commands in use. Your other workflows have /clip, /song.");
    expect(html).toContain("switch off or delete another one");
    expect(panel(command, discord(home), { commands: { others: ["clip"], max: 2 }, enabled: true })).not.toContain("no room");
  });

  test("a count we couldn't get isn't a zero", () => {
    const html = panel(command, discord(home));
    expect(html).toContain("can&#x27;t count your slash commands right now");
    expect(html).not.toContain("0 of");
  });

  test("shows for a slash command only", () => {
    expect(panel(joined(""), discord(home), { commands: { others: [], max: 5 } })).not.toContain("in use");
  });
});

test("a problem with one setting stands under that setting, once", () => {
  const html = panel(post("100000000000000999"), discord(home), { problem: { field: "channelId", message: "The bot can't find this channel." } });
  expect(html.split("The bot can&#x27;t find this channel")).toHaveLength(2);
  expect(html.indexOf("The bot can&#x27;t find this channel")).toBeGreaterThan(html.indexOf(">Channel<"));
});

describe("a photo of the stream in an embed", () => {
  const withPhoto = (imageUrl: string): Drawn => {
    const photo = insertStep(definitionWithTrigger("twitch.raid"), START, "phone.snapshot", {});
    return insertStep(photo.definition, { from: photo.nodeId, kind: "path:done" }, "discord.send_message", { channelId: CHANNEL, embed: { imageUrl, fields: [] } });
  };

  test("is offered for the pictures after a step that takes one", () => {
    expect(panel(withPhoto(""), discord(home))).toContain("Use the photo from &quot;Take a photo of my stream&quot;");
    const without = insertStep(definitionWithTrigger("twitch.raid"), START, "discord.send_message", { channelId: CHANNEL, embed: { imageUrl: "", fields: [] } });
    expect(panel(without, discord(home))).not.toContain("Use the photo");
  });

  test("shows as that photo once it is picked", () => {
    const { definition, nodeId } = withPhoto("");
    const photoId = definition.nodes.find((node) => node.type === "phone.snapshot")!.id;
    const node = definition.nodes.find((one) => one.id === nodeId)!;
    const picked = { ...node, config: { ...node.config, embed: { imageUrl: `{{ steps.${photoId}.url }}`, fields: [] } } };
    expect(panel({ definition: { ...definition, nodes: definition.nodes.map((one) => (one.id === nodeId ? picked : one)) }, nodeId }, discord(home))).toContain("The photo from &quot;Take a photo of my stream&quot;");
  });
});

describe("a Discord poll", () => {
  const poll = (config: Record<string, unknown> = {}) => insertStep(definitionWithTrigger("twitch.raid"), START, "discord.create_poll", { channelId: CHANNEL, ...config });

  test("has a text and an emoji for each answer, and says when an emoji isn't one", () => {
    const html = panel(poll({ answers: [{ text: "Hades", emoji: "🔥" }, { text: "Celeste", emoji: "fire" }] }), discord(home));
    expect(html).toContain('value="Hades"');
    expect(html).toContain('value="🔥"');
    expect(html.match(/Use one emoji, or leave it empty\./g)).toHaveLength(1);
    expect(html).toContain("2 to 10 answers, up to 55 characters each.");
  });

  test("can be picked to end it, and a normal message can't", () => {
    const after = ({ definition, nodeId }: Drawn) => insertStep(definition, { from: nodeId, kind: "next" }, "discord.end_poll", { messageId: `{{ steps.${nodeId}.messageId }}` });
    expect(panel(after(poll()), discord(home))).toContain("Start a Discord poll");
    expect(panel(after(post(CHANNEL)), discord(home))).toContain("no Discord poll to pick yet");
  });
});
