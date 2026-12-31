import { z } from "zod";
import { CooldownSchema } from "../audience/schema";
import { commandShape, defaultReply } from "./discord-command";
import { ButtonNameSchema, DiscordRoleSchema, DiscordServerSchema, DiscordVoiceSchema } from "./discord-fields";
import { filter, SAMPLE_USER, userOutputs } from "./twitch";
import { defineTrigger, type FieldDef, type OutputDef, type StepDef } from "./types";

/**
 * What happens in the streamer's own Discord server. The bot hands these in
 * (events/discord.ts). Nothing a bot does starts a workflow, ours
 * included. A poll of a bot that ended does: people voted in it.
 *
 * There is no "Who can use this?": that is about Twitch roles, and Discord has
 * its own place for who may use a command (Server settings › Integrations).
 */

const COMMON = { kind: "trigger", provider: "discord", requires: { product: "discord_bot" } } as const;

/** Snowflakes that belong to nothing: a test puts the streamer's own server and account in their place (tryItEvent). */
const SERVER = { id: "100000000000000001", name: "My server" };
const CHANNEL = { id: "300000000000000003", name: "general" };
const VOICE = { id: "600000000000000006", name: "Lounge" };
const ROLE = { id: "400000000000000004", name: "VIP" };
/** A test moves both dates, so the days stay the same (tryItEvent). */
const MEMBER = {
  id: "200000000000000002",
  name: "SampleMember",
  roles: [ROLE],
  joinedAt: "2026-11-22T20:00:00.000Z",
  accountCreatedAt: "2025-12-22T20:00:00.000Z",
  isBoosting: false,
};

const HEAD = { provider: "discord" as const, id: "sample", broadcasterId: "12345", occurredAt: "2026-12-22T20:00:00.000Z" };

/** What the bot knew about them when it happened (events/member-values.ts). */
export const MEMBER_FACT_OUTPUTS: readonly OutputDef[] = [
  { key: "member.roles", label: "Roles", type: "string", format: "roles", ownAccount: true },
  { key: "member.daysInServer", label: "Has been here for (days)", type: "number" },
  { key: "member.accountDays", label: "Account is (days) old", type: "number" },
  { key: "member.isBoosting", label: "Is boosting", type: "boolean" },
];
export const MEMBER_REF_OUTPUTS: readonly OutputDef[] = [
  { key: "member.name", label: "Member's name", type: "string" },
  { key: "member.id", label: "Member's Discord id", type: "string", discordPerson: "Member", hidden: true },
];
const MEMBER_OUTPUTS = [...MEMBER_REF_OUTPUTS, ...MEMBER_FACT_OUTPUTS];
export const SERVER_OUTPUTS: readonly OutputDef[] = [
  { key: "server.name", label: "Server name", type: "string", ownAccount: true },
  { key: "server.id", label: "Discord server id", type: "string", ownAccount: true, hidden: true },
];
export const channelOutputs = (channel: string): readonly OutputDef[] => [
  { key: "channel.name", label: "Channel name", type: "string", ownAccount: true },
  { key: "channel.id", label: "Discord channel id", type: "string", discordChannel: channel, ownAccount: true, hidden: true },
];
const ROLE_OUTPUTS: readonly OutputDef[] = [
  { key: "role.name", label: "Role name", type: "string", ownAccount: true },
  { key: "role.id", label: "Discord role id", type: "string", ownAccount: true, hidden: true },
];

const VOICE_OUTPUTS: readonly OutputDef[] = [
  { key: "voice.name", label: "Voice channel", type: "string", ownAccount: true },
  { key: "voice.id", label: "Discord voice channel id", type: "string", ownAccount: true, hidden: true },
];

const INVITE_OUTPUTS: readonly OutputDef[] = [
  { key: "invite.name", label: "Invite link", type: "string", ownAccount: true },
  { key: "invite.code", label: "Invite link's code", type: "string", ownAccount: true, hidden: true },
];

const SERVER_FIELD: FieldDef = { key: "serverId", label: "Server", input: "discord_server", help: "Leave empty for all your servers." };
const COOLDOWN_FIELD: FieldDef = { key: "cooldown", label: "Cooldown", input: "cooldown", advanced: true };
const cooldown = CooldownSchema.default(CooldownSchema.parse({}));

/** From before commands had their own page (catalog/command), which work with "/" too. Workflows that have it keep working. */
export const discordCommandUsed = defineTrigger({
  ...COMMON,
  hidden: true,
  type: "discord.command_used",
  category: "Chat",
  event: "discord.command_used",
  label: "Someone uses a slash command",
  icon: "square-slash",
  help: "Adds your own command, like /vote, to your Discord server. Runs when someone uses it. Who may use it is up to you, in Discord: Server settings › Integrations.",
  config: z.object({ ...commandShape, serverId: DiscordServerSchema, cooldown, filter }),
  fields: [
    { key: "commandName", label: "Command", input: "text", placeholder: "vote", help: "One word in lower case, without the /." },
    { key: "description", label: "Description", input: "text", placeholder: "Vote for the next game", help: "Discord shows it while people type the command." },
    {
      key: "takesText",
      label: "Text after the command",
      input: "select",
      options: [
        { value: "no", label: "No text" },
        { value: "optional", label: "They can add a text" },
        { value: "required", label: "They have to add a text" },
      ],
    },
    { key: "textHint", label: "What the text is for", input: "text", placeholder: "Your favorite game", showWhen: { key: "takesText", in: ["optional", "required"] } },
    { key: "reply", label: "The bot's answer", input: "text", placeholder: defaultReply("vote"), help: "Only the person who used the command sees it. It comes right away, before the first step." },
    SERVER_FIELD,
    COOLDOWN_FIELD,
  ],
  outputs: [...MEMBER_OUTPUTS, { key: "text", label: "Text after the command", type: "string" }, { key: "command", label: "Command", type: "string" }, ...channelOutputs("Channel of the command"), ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.command_used", data: { server: SERVER, member: MEMBER, channel: CHANNEL, command: "vote", text: "Mario Kart" } },
  summary: (c) => `When someone uses /${c.commandName}`,
  whenText: (c) => `/${c.commandName}`,
});

export const discordButtonClicked = defineTrigger({
  ...COMMON,
  type: "discord.button_clicked",
  category: "Chat",
  event: "discord.button_clicked",
  label: "Someone presses a button",
  icon: "mouse-pointer-click",
  help: "Runs when someone presses a workflow button with this name, under any message the bot sent in your Discord server.",
  config: z.object({ buttonName: ButtonNameSchema, serverId: DiscordServerSchema, cooldown, filter }),
  fields: [
    { key: "buttonName", label: "Button name", input: "text", placeholder: "join", help: "The name you gave the button, not the text on it. Capitals don't matter." },
    SERVER_FIELD,
    COOLDOWN_FIELD,
  ],
  outputs: [...MEMBER_OUTPUTS, { key: "button", label: "Button name", type: "string" }, ...channelOutputs("Channel of the button"), ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.button_clicked", data: { server: SERVER, member: MEMBER, channel: CHANNEL, messageId: "500000000000000005", button: "join" } },
  summary: (c) => `When someone presses "${c.buttonName}"`,
  whenText: (c) => `"${c.buttonName}" is pressed`,
});

export const discordMemberJoined = defineTrigger({
  ...COMMON,
  type: "discord.member_joined",
  category: "Community",
  event: "discord.member_joined",
  label: "Someone joins my Discord",
  icon: "user-plus",
  help: "Runs when someone joins your Discord server. Bots don't count. It can also tell which invite link they used, when Invite tracking is on. We don't always know the link, and then it is empty.",
  config: z.object({ serverId: DiscordServerSchema, filter }),
  fields: [SERVER_FIELD],
  outputs: [...MEMBER_OUTPUTS, ...INVITE_OUTPUTS, ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.member_joined", data: { server: SERVER, member: MEMBER, invite: { code: "abc123", name: "Instagram bio" } } },
  summary: () => "When someone joins my Discord",
});

export const discordMemberLeft = defineTrigger({
  ...COMMON,
  type: "discord.member_left",
  category: "Community",
  event: "discord.member_left",
  label: "Someone leaves my Discord",
  icon: "user-x",
  help: "Runs when someone leaves your Discord server, or is kicked or banned. Bots don't count. They are gone by then, so the steps after it can't give them a role.",
  config: z.object({ serverId: DiscordServerSchema, filter }),
  fields: [SERVER_FIELD],
  outputs: [...MEMBER_OUTPUTS, ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.member_left", data: { server: SERVER, member: MEMBER } },
  summary: () => "When someone leaves my Discord",
});

export const discordRulesAgreed = defineTrigger({
  ...COMMON,
  type: "discord.rules_agreed",
  category: "Community",
  event: "discord.rules_agreed",
  label: "Someone agrees to the rules",
  icon: "clipboard-check",
  help: "Runs when someone agrees to the rules of your Discord server, with the button under your rules or on Discord's own rules screen. Agreeing again soon after doesn't count, but much later it can.",
  config: z.object({ serverId: DiscordServerSchema, filter }),
  fields: [SERVER_FIELD],
  outputs: [...MEMBER_OUTPUTS, ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.rules_agreed", data: { server: SERVER, member: MEMBER } },
  summary: () => "When someone agrees to the rules",
});

export const discordServerBoosted = defineTrigger({
  ...COMMON,
  type: "discord.server_boosted",
  category: "Community",
  event: "discord.server_boosted",
  label: "Someone boosts my server",
  icon: "gem",
  help: "Runs when someone starts boosting your Discord server. A second boost of someone who boosts already doesn't count: Discord doesn't tell us about it.",
  config: z.object({ serverId: DiscordServerSchema, filter }),
  fields: [SERVER_FIELD],
  outputs: [...MEMBER_OUTPUTS, ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.server_boosted", data: { server: SERVER, member: { ...MEMBER, isBoosting: true } } },
  summary: () => "When someone boosts my server",
});

const roleConfig = z.object({ roleId: DiscordRoleSchema, filter });
const ROLE_FIELDS: readonly FieldDef[] = [{ key: "roleId", label: "Role", input: "discord_role" }];

export const discordRoleGained = defineTrigger({
  ...COMMON,
  type: "discord.role_gained",
  category: "Community",
  event: "discord.role_gained",
  label: "Someone gets a role",
  icon: "circle-plus",
  help: "Runs when someone gets this role in your Discord server. A role StreamWizard's bot gave doesn't count.",
  config: roleConfig,
  fields: ROLE_FIELDS,
  outputs: [...MEMBER_OUTPUTS, ...ROLE_OUTPUTS, ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.role_gained", data: { server: SERVER, member: MEMBER, role: ROLE } },
  summary: () => "When someone gets a role",
});

export const discordRoleLost = defineTrigger({
  ...COMMON,
  type: "discord.role_lost",
  category: "Community",
  event: "discord.role_lost",
  label: "Someone loses a role",
  icon: "circle-minus",
  help: "Runs when this role is taken off someone in your Discord server. Not when StreamWizard's bot takes it off, and not when they leave the server.",
  config: roleConfig,
  fields: ROLE_FIELDS,
  outputs: [...MEMBER_OUTPUTS, ...ROLE_OUTPUTS, ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.role_lost", data: { server: SERVER, member: MEMBER, role: ROLE } },
  summary: () => "When someone loses a role",
});

const voiceConfig = z.object({ voiceId: DiscordVoiceSchema, filter });
const VOICE_FIELDS: readonly FieldDef[] = [
  { key: "voiceId", label: "Voice channel", input: "discord_voice", help: "Pick the lobby to hear about every channel the bot makes for it." },
];

export const discordVoiceJoined = defineTrigger({
  ...COMMON,
  type: "discord.voice_joined",
  category: "Community",
  event: "discord.voice_joined",
  label: "Someone joins a voice channel",
  icon: "headphones",
  help: "Runs when someone comes into this voice channel, also from another one. Bots don't count. Leaving and coming back within a minute counts once.",
  config: voiceConfig,
  fields: VOICE_FIELDS,
  outputs: [...MEMBER_OUTPUTS, ...VOICE_OUTPUTS, ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.voice_joined", data: { server: SERVER, member: MEMBER, voice: VOICE } },
  summary: () => "When someone joins a voice channel",
});

export const discordVoiceLeft = defineTrigger({
  ...COMMON,
  type: "discord.voice_left",
  category: "Community",
  event: "discord.voice_left",
  label: "Someone leaves a voice channel",
  icon: "headphone-off",
  help: "Runs when someone leaves this voice channel, also when they go to another one. Bots don't count. Leaving twice within a minute counts once.",
  config: voiceConfig,
  fields: VOICE_FIELDS,
  outputs: [...MEMBER_OUTPUTS, ...VOICE_OUTPUTS, ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.voice_left", data: { server: SERVER, member: MEMBER, voice: VOICE } },
  summary: () => "When someone leaves a voice channel",
});

export const discordAccountLinked = defineTrigger({
  ...COMMON,
  type: "discord.account_linked",
  category: "Community",
  event: "discord.account_linked",
  label: "Someone connects Twitch and Discord",
  icon: "link",
  help: 'Runs when someone in your Discord server connects their Twitch account. They do that with the "Connect your Twitch account" message you post from the Roles page. Steps after it can use both accounts.',
  config: z.object({ serverId: DiscordServerSchema, filter }),
  fields: [SERVER_FIELD],
  outputs: [...MEMBER_OUTPUTS, ...userOutputs("user", "Connected viewer"), ...SERVER_OUTPUTS],
  sample: { ...HEAD, type: "discord.account_linked", data: { server: SERVER, member: MEMBER, user: SAMPLE_USER } },
  summary: () => "When someone connects Twitch and Discord",
});

export const discordPollEnded = defineTrigger({
  ...COMMON,
  type: "discord.poll_ended",
  category: "Community",
  event: "discord.poll_ended",
  label: "A poll ends",
  icon: "chart-no-axes-column",
  help: "Runs when a poll in your Discord server ends, whoever started it. You get the winner and the number of votes, never who voted for what. At a tie the winner is the first of the answers that tied.",
  config: z.object({ serverId: DiscordServerSchema, filter }),
  fields: [SERVER_FIELD],
  outputs: [
    { key: "winner", label: "Winner", type: "string" },
    { key: "winnerVotes", label: "Votes for the winner", type: "number" },
    { key: "winnerPercent", label: "Winner's share (%)", type: "number" },
    { key: "totalVotes", label: "Votes in total", type: "number" },
    { key: "isTie", label: "It's a tie", type: "boolean" },
    { key: "question", label: "Question", type: "string" },
    ...channelOutputs("Channel of the poll"),
    ...SERVER_OUTPUTS,
  ],
  sample: {
    ...HEAD,
    type: "discord.poll_ended",
    data: { server: SERVER, channel: CHANNEL, messageId: "500000000000000005", question: "Which game is next?", winner: "Mario Kart", winnerVotes: 12, winnerPercent: 60, totalVotes: 20, isTie: false },
  },
  summary: () => "When a poll ends in my Discord",
});

export const DISCORD_TRIGGERS: readonly StepDef[] = [discordCommandUsed, discordButtonClicked, discordMemberJoined, discordMemberLeft, discordRulesAgreed, discordServerBoosted, discordRoleGained, discordRoleLost, discordAccountLinked, discordPollEnded, discordVoiceJoined, discordVoiceLeft];
