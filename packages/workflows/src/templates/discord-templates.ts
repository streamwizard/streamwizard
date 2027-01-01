import { MAX_WAIT_SECONDS } from "../catalog/flow";
import { DEFINITION_SCHEMA_VERSION, type WorkflowNode } from "../definition/schema";
import { LIVE_EVENT } from "../waits/waits";
import { player, type TemplateOptions, type WorkflowTemplate } from "./template";

// Starter workflows with something of the streamer's Discord server in them.

const HOUR = 3600;

export const discordNewcomerOnStream: WorkflowTemplate = {
  slug: "discord-newcomer-on-stream",
  name: "New Discord members on stream",
  description: "When someone joins your Discord while you're live, show their name on stream.",
  icon: "user-plus",
  needsOverlayPlayer: true,
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "discord.member_joined", config: {} },
      { id: "stream", type: "twitch.stream_now", config: {} },
      { id: "live", type: "flow.condition", config: { when: { field: "steps.stream.live", op: "eq", value: true } } },
      { id: "show", type: "overlay.show_message", config: { ...player(o), text: "{{ event.member.name }} just joined the Discord!", seconds: 8 } },
      { id: "end", type: "flow.end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "stream", kind: "next" },
      { from: "stream", to: "live", kind: "next" },
      { from: "live", to: "show", kind: "yes" },
      { from: "live", to: "end", kind: "no" },
    ],
  }),
};

const WELCOMES = [
  { id: "p1", name: "First", text: "Hey {{ event.member.name }}, welcome! Grab a seat." },
  { id: "p2", name: "Second", text: "{{ event.member.name }} is here. Say hi, everyone!" },
  { id: "p3", name: "Third", text: "Look who made it! Good to have you, {{ event.member.name }}." },
] as const;

export const discordRandomWelcome: WorkflowTemplate = {
  slug: "discord-random-welcome",
  name: "Welcomes that aren't always the same",
  description: "Greet new Discord members with one of three texts, picked at random. Pick your welcome channel in each of the three.",
  icon: "shuffle",
  needsOverlayPlayer: false,
  needsDiscordChannel: true,
  build: () => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "discord.member_joined", config: {} },
      { id: "pick", type: "flow.random_split", config: { paths: WELCOMES.map(({ id, name }) => ({ id, name, weight: 1 })) } },
      ...WELCOMES.map(({ id, text }) => ({ id: `welcome_${id}`, type: "discord.send_message", config: { text } })),
    ],
    edges: [{ from: "trigger", to: "pick", kind: "next" }, ...WELCOMES.map(({ id }) => ({ from: "pick", to: `welcome_${id}`, kind: `path:${id}` as const }))],
  }),
};

export const discordThankRaiders: WorkflowTemplate = {
  slug: "discord-thank-raiders",
  name: "Thank raiders in Discord",
  description: "When someone raids you, post a thank you in Discord with a link to their channel.",
  icon: "swords",
  needsOverlayPlayer: false,
  needsDiscordChannel: true,
  build: () => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "twitch.raid", config: {} },
      {
        id: "thanks",
        type: "discord.send_message",
        config: { text: "{{ event.from.name }} raided with {{ event.viewers }} viewers. Thank you! Go give them a follow: https://twitch.tv/{{ event.from.login }}" },
      },
    ],
    edges: [{ from: "trigger", to: "thanks", kind: "next" }],
  }),
};

export const discordLinkedHello: WorkflowTemplate = {
  slug: "discord-linked-hello",
  name: "Say hi to connected viewers",
  description: "When a Discord member connects their Twitch account, say hi to them in your Twitch chat.",
  icon: "link",
  needsOverlayPlayer: false,
  build: () => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "discord.account_linked", config: {} },
      { id: "hi", type: "twitch.send_chat", config: { message: "Hi @{{ event.user.name }}! Good to see you here and in the Discord.", sendAs: "bot" } },
    ],
    edges: [{ from: "trigger", to: "hi", kind: "next" }],
  }),
};

export const discordSoundButton: WorkflowTemplate = {
  slug: "discord-sound-button",
  name: "Sound button in Discord",
  description: 'Members press a button in Discord and your stream hears a sound. Once every 30 seconds. Name the button "sound" in your Discord message.',
  icon: "volume-2",
  needsOverlayPlayer: true,
  needsMedia: true,
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "discord.button_clicked", config: { buttonName: "sound", cooldown: { globalSeconds: 30, userSeconds: 0 } } },
      { id: "sound", type: "overlay.play_sound", config: { ...player(o) } },
    ],
    edges: [{ from: "trigger", to: "sound", kind: "next" }],
  }),
};

export const discordHelpNewcomers: WorkflowTemplate = {
  slug: "discord-help-newcomers",
  name: "Help new members pick a role",
  description: "Someone who still has no role a day after they joined gets a friendly nudge in the channel you pick.",
  icon: "hourglass",
  needsOverlayPlayer: false,
  needsDiscordChannel: true,
  build: () => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "discord.member_joined", config: {} },
      { id: "wait", type: "flow.wait", config: { seconds: 24 * HOUR } },
      { id: "member", type: "discord.lookup_member", config: { personFrom: "discord", memberId: "{{ event.member.id }}" } },
      { id: "no_role", type: "flow.condition", config: { when: { field: "steps.member.roles", op: "not_exists" } } },
      {
        id: "help",
        type: "discord.send_message",
        config: { text: "Hey {{ steps.member.name }}, finding your way? Pick a role to see the rest of the server, or ask here if you're stuck.", ping: "{{ event.member.id }}" },
      },
      { id: "end", type: "flow.end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "wait", kind: "next" },
      { from: "wait", to: "member", kind: "next" },
      { from: "member", to: "no_role", kind: "next" },
      { from: "no_role", to: "help", kind: "yes" },
      { from: "no_role", to: "end", kind: "no" },
    ],
  }),
};

export const discordBoostAlert: WorkflowTemplate = {
  slug: "discord-boost-alert",
  name: "Boost alert on stream",
  description: "When someone boosts your Discord server, thank them on stream.",
  icon: "gem",
  needsOverlayPlayer: true,
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "discord.server_boosted", config: {} },
      { id: "show", type: "overlay.show_message", config: { ...player(o), text: "{{ event.member.name }} just boosted the Discord. Thank you!", seconds: 8 } },
    ],
    edges: [{ from: "trigger", to: "show", kind: "next" }],
  }),
};

const birthdaySteps = (when: string, options: TemplateOptions): WorkflowNode[] => [
  { id: `${when}-chat`, type: "twitch.send_chat", config: { message: "It's {{ event.member.name }}'s birthday today! Happy birthday 🎂", sendAs: "bot" } },
  { id: `${when}-show`, type: "overlay.show_message", config: { ...player(options), text: "Happy birthday, {{ event.member.name }}!", imageUrl: "", seconds: 10 } },
];

/** The birthday message goes up in the morning, and most streams are later that day. */
export const birthdayOnStream: WorkflowTemplate = {
  slug: "birthday-on-stream",
  name: "Celebrate a birthday on stream",
  description: "When it's somebody's birthday in your Discord, say so in chat and on stream. Offline then? It waits until you go live, up to 24 hours.",
  icon: "cake",
  needsOverlayPlayer: true,
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "discord.member_birthday", config: {} },
      { id: "stream", type: "twitch.stream_now", config: {} },
      { id: "live", type: "flow.condition", config: { when: { all: [{ field: "steps.stream.live", op: "eq", value: true }] } } },
      ...birthdaySteps("now", o),
      { id: "wait", type: "flow.wait_for", config: { event: LIVE_EVENT, who: "anyone", command: "", seconds: MAX_WAIT_SECONDS } },
      // Then there are people to say it to.
      { id: "settle", type: "flow.wait", config: { seconds: 600 } },
      ...birthdaySteps("later", o),
      { id: "end", type: "flow.end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "stream", kind: "next" },
      { from: "stream", to: "live", kind: "next" },
      { from: "live", to: "now-chat", kind: "yes" },
      { from: "now-chat", to: "now-show", kind: "next" },
      { from: "live", to: "wait", kind: "no" },
      { from: "wait", to: "settle", kind: "yes" },
      { from: "wait", to: "end", kind: "no" },
      { from: "settle", to: "later-chat", kind: "next" },
      { from: "later-chat", to: "later-show", kind: "next" },
    ],
  }),
};

export const DISCORD_TEMPLATES: readonly WorkflowTemplate[] = [
  discordNewcomerOnStream,
  discordRandomWelcome,
  discordThankRaiders,
  discordLinkedHello,
  discordSoundButton,
  discordHelpNewcomers,
  discordBoostAlert,
  birthdayOnStream,
];
