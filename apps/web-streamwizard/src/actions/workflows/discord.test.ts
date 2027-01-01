import { afterAll, beforeEach, describe, expect, mock, spyOn, test } from "bun:test";
import { definitionWithTrigger, insertStep } from "@repo/workflows/definition/edit";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import * as tracking from "@/lib/tracking/track";
import type { ServerLook } from "@/server/workflows/discord-lists";

// Saving, switching and deleting a workflow with Discord in it: what may go on,
// what happens while Discord doesn't answer, when the bot hears about it, and
// what a Try it of one does.

const WORKFLOW = "4a1f0c2e-8b7d-4c3a-9e5f-1d2c3b4a5e6f";
const HOME = "100000000000009001";
const SECOND = "100000000000009002";
const ME = "100000000000000001";
const CHANNEL = "100000000000000101";
const NEW_CHANNEL = "100000000000000102";

let sent: { enabled: boolean | null }[] = [];
let switched: boolean[] = [];
let saved: { enabled: boolean; definition: WorkflowDefinition } | null = null;
let others: { id: string; enabled: boolean; triggerType: string; triggerConfig: unknown }[] = [];
let look: ServerLook;
let refreshed: string[] = [];
let later: Promise<unknown>[] = [];
let products = ["discord_bot"];
let tried: { event?: { data: unknown } }[] = [];
let shared: WorkflowDefinition | null = null;
/** Another tab gets a command on right after the check, so the database says no. */
let race: (() => void) | null = null;
const lostRace = () => {
  race?.();
  if (race) throw new realWorkflows.WorkflowCommandError();
};

const trackSpy = spyOn(tracking, "track").mockResolvedValue(undefined);

// Spread the real exports: bun shares module mocks across test files.
const realServer = await import("next/server");
mock.module("next/server", () => ({ ...realServer, after: (work: () => Promise<unknown>) => void later.push(work()) }));
const realCache = await import("next/cache");
mock.module("next/cache", () => ({ ...realCache, revalidatePath: () => {}, revalidateTag: () => {} }));
const realAuth = await import("@/lib/auth");
mock.module("@/lib/auth", () => ({ ...realAuth, tryAuthContext: async () => ({ user: { id: "user-1" }, supabase: {}, broadcasterId: "1" }) }));
const realUser = await import("@repo/supabase/queries/users/user");
mock.module("@repo/supabase/queries/users/user", () => ({ ...realUser, getTwitchLinkByUserId: async () => ({ twitch_scopes: null }) }));
const realLimits = await import("@/lib/workflows/limits");
mock.module("@/lib/workflows/limits", () => ({
  ...realLimits,
  loadStepProducts: async () => products,
  loadWorkflowLimits: async () => ({ max_workflows: 3, max_steps_per_workflow: 20, allowed_step_types: null }),
}));
const realWs = await import("@repo/ws-client");
mock.module("@repo/ws-client", () => ({
  ...realWs,
  broadcastToUser: async (_user: string, _type: string, message: (typeof tried)[number]) => {
    if (message.event) tried.push(message);
    return { ok: true };
  },
}));
const realCommands = await import("@repo/supabase/queries/commands/chat-commands");
mock.module("@repo/supabase/queries/commands/chat-commands", () => ({ ...realCommands, listChatCommands: async () => [] }));
const realWorkflows = await import("@repo/supabase/queries/workflows/workflows");
mock.module("@repo/supabase/queries/workflows/workflows", () => ({
  ...realWorkflows,
  saveWorkflowVersion: async (_client: unknown, input: { enabled: boolean | null }) => {
    lostRace();
    sent.push(input);
    return { workflowId: WORKFLOW, version: 4, enabled: input.enabled ?? saved?.enabled ?? false, becameOwn: false };
  },
}));
const realManage = await import("@repo/supabase/queries/workflows/manage");
mock.module("@repo/supabase/queries/workflows/manage", () => ({
  ...realManage,
  countWorkflows: async () => 0,
  getWorkflowForEdit: async () => saved && { id: WORKFLOW, name: "Mine", version: 3, ...saved },
  listWorkflows: async () => others,
  setWorkflowEnabled: async (_client: unknown, _user: string, _id: string, enabled: boolean) => {
    lostRace();
    switched.push(enabled);
    return true;
  },
  deleteWorkflow: async () => true,
}));
const realTriggers = await import("@repo/supabase/queries/workflows/triggers");
mock.module("@repo/supabase/queries/workflows/triggers", () => ({
  ...realTriggers,
  getWorkflowTriggerForTest: async () => {
    const trigger = saved?.definition.nodes[0];
    return trigger ? { workflow_id: WORKFLOW, version: 3, trigger_type: trigger.type, config: trigger.config } : null;
  },
}));
const realServers = await import("@repo/supabase/queries/discord/servers/servers");
mock.module("@repo/supabase/queries/discord/servers/servers", () => ({
  ...realServers,
  listActiveServers: async () => [HOME, SECOND].map((id) => ({ server: { guild_id: id, name: id, added_by_discord_user_id: ME } })),
}));
const realDiscordLimits = await import("@repo/supabase/queries/discord/servers/limits");
mock.module("@repo/supabase/queries/discord/servers/limits", () => ({ ...realDiscordLimits, getDiscordLimitsForUser: async () => ({ max_commands: 2 }) }));
const realLists = await import("@/server/workflows/discord-lists");
mock.module("@/server/workflows/discord-lists", () => ({ ...realLists, lookAtServer: async () => look }));

const realLibrary = await import("@/lib/workflows/library");
mock.module("@/lib/workflows/library", () => ({ ...realLibrary, loadSharedContent: async () => ({ id: "s1", name: "Shared", content: { definition: shared, leftOut: [] } }) }));
const realNew = await import("@/lib/workflows/new-workflow");
mock.module("@/lib/workflows/new-workflow", () => ({ ...realNew, firstPlayerId: async () => null }));

const { discordBot } = await import("@/server/discord/servers/bot");
const refreshSpy = spyOn(discordBot, "refreshServer").mockImplementation(async (guildId) => {
  refreshed.push(guildId);
  return { ok: false, reason: "unreachable", error: "The bot is down." };
});
afterAll(() => {
  trackSpy.mockRestore();
  refreshSpy.mockRestore();
});

const { saveWorkflow } = await import("./save");
const { createBlankWorkflow, deleteWorkflow, setWorkflowEnabled } = await import("./manage");
const { previewTryWorkflow, tryWorkflow } = await import("./run");
const { createWorkflowFromShared } = await import("./share");

const START = { from: "trigger", kind: "next" } as const;
const post = (channelId: string, trigger = definitionWithTrigger("twitch.raid")) =>
  insertStep(trigger, START, "discord.send_message", { channelId, text: "Hi", embed: null, buttons: [], ping: "" }).definition;
const command = (commandName: string, serverId = "") => definitionWithTrigger("discord.command_used", { commandName, description: "Does a thing", serverId });
const commandWorkflow = (commandName: string, serverId = "") => insertStep(command(commandName, serverId), START, "twitch.send_chat", { message: "Hi" }).definition;
const other = (id: string, commandName: string, { enabled = true, serverId = "" } = {}) => ({
  id,
  enabled,
  triggerType: "discord.command_used",
  triggerConfig: { commandName, serverId },
});
const save = (definition: unknown, enabled: boolean | null = null) => saveWorkflow({ workflowId: WORKFLOW, name: "Mine", definition, enabled, expectedVersion: 3 });

const refreshes = async () => {
  await Promise.all(later);
  return refreshed;
};

beforeEach(() => {
  sent = [];
  switched = [];
  saved = null;
  others = [];
  refreshed = [];
  later = [];
  products = ["discord_bot"];
  tried = [];
  race = null;
  look = {
    status: "ready",
    lists: { readAt: 0, channels: [CHANNEL, NEW_CHANNEL].map((id) => ({ id, type: 0, name: id, parent_id: null, position: 0 })), roles: [], whyNotGive: () => null },
  };
});

describe("a channel that isn't the streamer's", () => {
  test("is saved so no work is lost, but switched off, with the sentence at its field", async () => {
    const { data } = await save(post("100000000000000777"), true);
    expect(sent[0]?.enabled).toBe(false);
    expect(data?.issues[0]).toMatchObject({ field: "channelId" });
    expect(data?.blocked).toContain("can't find this channel");
  });

  test("can't be switched on from the list either", async () => {
    saved = { enabled: false, definition: post("100000000000000777") };
    expect((await setWorkflowEnabled(WORKFLOW, true)).error).toContain("can't find this channel");
    expect(switched).toEqual([]);
  });

  test("isn't tried from edits that aren't saved yet", async () => {
    saved = { enabled: false, definition: post(CHANNEL) };
    const { actions, error } = await previewTryWorkflow(WORKFLOW, {}, post("100000000000000777"));
    expect(error).toContain("can't find this channel");
    expect(actions).toEqual([]);
  });

  test("comes along with a copy from the library only switched off", async () => {
    shared = post("100000000000000777");
    expect((await createWorkflowFromShared("shared-abc123", "Europe/Amsterdam")).error).toBeNull();
    expect(sent).toMatchObject([{ enabled: false }]);
  });
});

describe("while Discord doesn't answer", () => {
  beforeEach(() => {
    look = { status: "not_answering" };
  });

  test("a workflow that is on and keeps its channel is saved and stays on", async () => {
    saved = { enabled: true, definition: post(CHANNEL) };
    const { data, error } = await save(post(CHANNEL));
    expect(error).toBeNull();
    expect(sent[0]?.enabled).toBeNull();
    expect(data).toMatchObject({ enabled: true, blocked: null });
  });

  test("a workflow that is on doesn't get a channel nobody checked", async () => {
    saved = { enabled: true, definition: post(CHANNEL) };
    const { error } = await save(post(NEW_CHANNEL));
    expect(error).toContain("Discord didn't answer");
    expect(error).toContain("Nothing was saved");
    expect(sent).toEqual([]);
  });

  test("a workflow that is off is saved as always, but doesn't go on", async () => {
    saved = { enabled: false, definition: post(CHANNEL) };
    expect((await save(post(NEW_CHANNEL))).error).toBeNull();
    expect((await save(post(NEW_CHANNEL), true)).error).toContain("Discord didn't answer");
    expect((await setWorkflowEnabled(WORKFLOW, true)).error).toContain("Discord didn't answer");
    expect(switched).toEqual([]);
    expect(sent).toHaveLength(1);
  });
});

describe("slash commands", () => {
  test("a name another workflow has on is saved, but not switched on", async () => {
    others = [other("w2", "vote")];
    const { data } = await save(commandWorkflow("vote"), true);
    expect(data).toMatchObject({ enabled: false, issues: [], issuesWhileOn: [{ field: "commandName", nodeId: "trigger" }] });
    expect(data?.blocked).toContain("already has /vote");
  });

  test("the name is free while that workflow is off, in another server, or the workflow itself", async () => {
    others = [other("w2", "vote", { enabled: false }), other("w3", "vote", { serverId: SECOND }), other(WORKFLOW, "vote")];
    expect((await save(commandWorkflow("vote", HOME), true)).data).toMatchObject({ enabled: true, blocked: null });
  });

  test("the plan's number of commands holds for switching on", async () => {
    others = [other("w2", "a"), other("w3", "b")];
    saved = { enabled: false, definition: commandWorkflow("c") };
    expect((await setWorkflowEnabled(WORKFLOW, true)).error).toContain("2 slash commands");
    expect(switched).toEqual([]);
  });

  test("one that another tab takes in between gets the same sentence, for a switch and for a save", async () => {
    race = () => void (others = [other("w2", "vote")]);
    saved = { enabled: false, definition: commandWorkflow("vote") };
    expect((await setWorkflowEnabled(WORKFLOW, true)).error).toContain("already has /vote");
    others = [];
    expect((await save(commandWorkflow("vote"), true)).error).toContain("already has /vote");
    // The other one is off again by the time we look why.
    others = [];
    race = () => {};
    expect((await setWorkflowEnabled(WORKFLOW, true)).error).toContain("at the same moment. Try again");
    expect({ sent, switched }).toEqual({ sent: [], switched: [] });
  });

  test("a name Discord doesn't take is said at its field", async () => {
    const { data } = await save(commandWorkflow("Vote Now"), true);
    expect(data?.enabled).toBe(false);
    expect(data?.issues[0]).toMatchObject({ field: "commandName" });
  });
});

describe("the bot hears about a change to what starts a workflow in Discord", () => {
  test("in every server its command was and is in", async () => {
    saved = { enabled: true, definition: commandWorkflow("vote", HOME) };
    await save(commandWorkflow("vote", SECOND));
    expect((await refreshes()).sort()).toEqual([HOME, SECOND]);
  });

  test.each(["discord.button_clicked", "discord.member_joined", "discord.role_gained", "discord.role_lost", "discord.account_linked", "discord.member_birthday"])(
    "also about %s",
    async (type) => {
      saved = { enabled: true, definition: definitionWithTrigger(type, { serverId: HOME }) };
      expect((await setWorkflowEnabled(WORKFLOW, false)).success).toBe(true);
      expect(await refreshes()).toEqual([HOME]);
    },
  );

  test("also when nothing in Discord starts it any more", async () => {
    saved = { enabled: true, definition: commandWorkflow("vote", HOME) };
    await save(post(CHANNEL));
    expect(await refreshes()).toEqual([HOME]);
  });

  test("when it is switched off or deleted, and a bot that is down fails neither", async () => {
    saved = { enabled: true, definition: commandWorkflow("vote", HOME) };
    expect((await setWorkflowEnabled(WORKFLOW, false)).success).toBe(true);
    expect((await deleteWorkflow(WORKFLOW)).success).toBe(true);
    expect(await refreshes()).toEqual([HOME, HOME]);
  });

  test("and not about a workflow that something on Twitch starts", async () => {
    saved = { enabled: true, definition: post(CHANNEL) };
    await save(post(NEW_CHANNEL));
    await deleteWorkflow(WORKFLOW);
    expect(await refreshes()).toEqual([]);
  });
});

describe("Try it", () => {
  const answers = () => insertStep(command("vote"), START, "discord.send_message", { channelId: "{{ event.channel.id }}", text: "Hi", embed: null, buttons: [], ping: "everyone" }).definition;

  test("says what it does for real, in which channel, and that nobody gets a ping", async () => {
    saved = { enabled: false, definition: answers() };
    const { actions, error } = await previewTryWorkflow(WORKFLOW, { "channel.id": CHANNEL });
    expect(error).toBeNull();
    const details = Object.fromEntries(actions[0]?.details.map(({ label, value }) => [label, value]) ?? []);
    expect(details).toMatchObject({ Channel: CHANNEL, "Who gets a ping": expect.stringContaining("Nobody") });
  });

  test("runs in the channel they picked, as the streamer", async () => {
    saved = { enabled: false, definition: answers() };
    expect((await tryWorkflow(WORKFLOW, { "channel.id": CHANNEL })).error).toBeNull();
    expect(tried[0]?.event?.data).toMatchObject({ command: "vote", channel: { id: CHANNEL }, member: { id: ME }, server: { id: HOME } });
  });

  test("names their own channel, and says it in general while Discord doesn't answer", async () => {
    saved = { enabled: false, definition: post(CHANNEL) };
    const shown = async () => (await previewTryWorkflow(WORKFLOW, {})).actions[0]?.details.find(({ label }) => label === "Channel")?.value;
    expect(await shown()).toBe(`#${CHANNEL}`);
    look = { status: "not_answering" };
    expect(await shown()).toBe("A channel in your Discord server");
  });

  test("names the forum and its tags", async () => {
    const forum = { id: "100000000000000301", type: 15, name: "ideas", parent_id: null, position: 1, available_tags: [{ id: "400000000000000001", name: "Live", moderated: false }, { id: "400000000000000002", name: "News", moderated: false }] };
    if (look.status === "ready") look.lists.channels.push(forum as never);
    const config = { channelId: forum.id, title: "Hello", tagIds: forum.available_tags.map(({ id }) => id), text: "Hi", embed: null, buttons: [], ping: "" };
    saved = { enabled: false, definition: insertStep(definitionWithTrigger("twitch.raid"), START, "discord.create_forum_post", config).definition };
    const shown = async () => Object.fromEntries((await previewTryWorkflow(WORKFLOW, {})).actions[0]?.details.map(({ label, value }) => [label, value]) ?? []);
    expect(await shown()).toMatchObject({ Forum: "ideas", Tags: "Live, News" });
    look = { status: "not_answering" };
    expect(await shown()).toMatchObject({ Forum: "A forum in your Discord server", Tags: "2 tags of the forum" });
  });

  test("asks for the channel, and refuses one that isn't theirs", async () => {
    saved = { enabled: false, definition: answers() };
    expect((await tryWorkflow(WORKFLOW)).error).toContain("Pick the channel");
    expect((await tryWorkflow(WORKFLOW, { "channel.id": "100000000000000777" })).error).toContain("can't find that channel");
    expect(tried).toEqual([]);
  });

  test("a role is asked about first, and goes to the streamer", async () => {
    const role = "100000000000000201";
    if (look.status === "ready") look.lists.roles = [{ id: role, name: "VIP" }] as never;
    const joined = definitionWithTrigger("discord.member_joined", { serverId: "" });
    saved = { enabled: false, definition: insertStep(joined, START, "discord.give_role", { personFrom: "discord", memberId: "{{ event.member.id }}", roleId: role }).definition };
    const { actions } = await previewTryWorkflow(WORKFLOW, {});
    expect(actions[0]?.asksFirst).toBe(true);
    expect(actions[0]?.details).toContainEqual({ label: "Role", value: "VIP" });
    await tryWorkflow(WORKFLOW);
    expect(tried[0]?.event?.data).toMatchObject({ member: { id: ME } });
  });
});

test("without the invite nothing of Discord goes on, and Discord isn't asked", async () => {
  products = [];
  look = { status: "not_answering" };
  const { data } = await save(post(CHANNEL), true);
  expect(data?.enabled).toBe(false);
  expect(data?.issues[0]?.message).toContain("invite only");
  saved = { enabled: false, definition: post(CHANNEL) };
  expect((await setWorkflowEnabled(WORKFLOW, true)).error).toContain("invite only");
  await createBlankWorkflow("discord.member_joined", "Europe/Amsterdam");
  expect(sent.map(({ enabled }) => enabled)).toEqual([false, false]);
  expect(switched).toEqual([]);
});
