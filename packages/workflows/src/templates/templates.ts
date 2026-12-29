import type { Cooldown } from "../audience/schema";
import { DEFINITION_SCHEMA_VERSION, type WorkflowDefinition } from "../definition/schema";

/**
 * Starter workflows for "New workflow". Each one is a complete definition the
 * streamer can switch on after at most one choice (two with `needsMedia`): steps that play in an
 * overlay need a Workflow player, passed in as `overlayItemId` (the dashboard
 * creates one when the streamer has none). Without it those steps stay
 * unset and show "missing a setting" until a player is picked.
 */

export type TemplateOptions = { overlayItemId: string | null };

export type TemplateValue = { scope: "channel" | "viewer"; name: string; kind: "number" | "text" | "boolean" };

/** The command that starts it, made on the Commands page. Without `onDiscord` it is for Twitch chat only, until the streamer switches Discord on there. */
export type TemplateCommand = { name: string; who: "everyone" | "moderator"; cooldown: Cooldown; onDiscord?: boolean };

export type WorkflowTemplate = {
  slug: string;
  name: string;
  description: string;
  /** lucide-react icon name. */
  icon: string;
  /** True when a step plays in a Workflow player. */
  needsOverlayPlayer: boolean;
  /** True when the streamer still has to pick a file of their own, so it starts with one step to finish. */
  needsMedia?: boolean;
  /** The saved values its steps use, made with it (one that's already there is kept). `name` must give the key the steps have. */
  values?: readonly TemplateValue[];
  /** Made with it when its trigger is "Someone uses my command". */
  command?: TemplateCommand;
  build(options: TemplateOptions): WorkflowDefinition;
};

function player(options: TemplateOptions): Record<string, string> {
  return options.overlayItemId ? { overlayItemId: options.overlayItemId } : {};
}

export const thankRaiders: WorkflowTemplate = {
  slug: "thank-raiders",
  name: "Thank raiders",
  description: "Thank the raider in chat, give them a shoutout and play one of their best clips on stream.",
  icon: "swords",
  needsOverlayPlayer: true,
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "twitch.raid", config: {} },
      {
        id: "thanks",
        type: "twitch.send_chat",
        config: { message: "Thanks for the raid, {{ event.from.name }}! Welcome to all {{ event.viewers }} of you!", sendAs: "bot" },
      },
      { id: "shoutout", type: "twitch.shoutout", config: { userId: "{{ event.from.id }}" } },
      {
        id: "clip",
        type: "overlay.play_clip",
        config: { ...player(o), channelId: "{{ event.from.id }}", caption: "Go check out {{ event.from.name }}!" },
      },
    ],
    edges: [
      { from: "trigger", to: "thanks", kind: "next" },
      { from: "thanks", to: "shoutout", kind: "next" },
      { from: "shoutout", to: "clip", kind: "next" },
    ],
  }),
};

export const welcomeSubs: WorkflowTemplate = {
  slug: "welcome-subs",
  name: "Welcome new subs",
  description: "Welcome new subscribers in chat, and thank people who resub for their months.",
  icon: "star",
  needsOverlayPlayer: false,
  build: () => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "twitch.subscribe", config: {} },
      { id: "resub", type: "flow.condition", config: { when: { field: "event.isResub", op: "eq", value: true } } },
      {
        id: "back",
        type: "twitch.send_chat",
        config: { message: "Thanks for {{ event.months }} months, {{ event.user.name }}!", sendAs: "bot" },
      },
      {
        id: "welcome",
        type: "twitch.send_chat",
        config: { message: "Welcome to the team, {{ event.user.name }}!", sendAs: "bot" },
      },
    ],
    edges: [
      { from: "trigger", to: "resub", kind: "next" },
      { from: "resub", to: "back", kind: "yes" },
      { from: "resub", to: "welcome", kind: "no" },
    ],
  }),
};

export const celebrateCheers: WorkflowTemplate = {
  slug: "celebrate-big-cheers",
  name: "Celebrate big cheers",
  description: "When someone cheers 500 bits or more, post an announcement and show it on stream.",
  icon: "gem",
  needsOverlayPlayer: true,
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "twitch.cheer", config: {} },
      { id: "big", type: "flow.condition", config: { when: { field: "event.bits", op: "gte", value: 500 } } },
      {
        id: "announce",
        type: "twitch.announcement",
        config: { message: '{{ event.user.name | "Someone" }} just cheered {{ event.bits }} bits. Thank you!' },
      },
      {
        id: "show",
        type: "overlay.show_message",
        config: { ...player(o), text: '{{ event.user.name | "Someone" }} cheered {{ event.bits }} bits!', seconds: 8 },
      },
      { id: "end", type: "flow.end", config: {} },
    ],
    edges: [
      { from: "trigger", to: "big", kind: "next" },
      { from: "big", to: "announce", kind: "yes" },
      { from: "announce", to: "show", kind: "next" },
      { from: "big", to: "end", kind: "no" },
    ],
  }),
};

export const channelPointClip: WorkflowTemplate = {
  slug: "channel-point-clip",
  name: "Channel point clip",
  description: "When someone redeems a reward, play one of your own clips on stream.",
  icon: "sparkles",
  needsOverlayPlayer: true,
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "twitch.redemption", config: {} },
      {
        id: "clip",
        type: "overlay.play_clip",
        config: { ...player(o), channelId: "", caption: "{{ event.user.name }} redeemed {{ event.reward.title }}" },
      },
    ],
    edges: [{ from: "trigger", to: "clip", kind: "next" }],
  }),
};

export const channelPointSound: WorkflowTemplate = {
  slug: "channel-point-sound",
  name: "Channel point sound",
  description: "When someone redeems a reward, play a sound from your media on stream.",
  icon: "volume-2",
  needsOverlayPlayer: true,
  needsMedia: true,
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "twitch.redemption", config: {} },
      { id: "sound", type: "overlay.play_sound", config: { ...player(o) } },
    ],
    edges: [{ from: "trigger", to: "sound", kind: "next" }],
  }),
};

export const hypeCommand: WorkflowTemplate = {
  slug: "hype-command",
  name: "Hype command",
  description: "Anyone can type !hype to post a hype announcement and flash it on stream. Once every 30 seconds.",
  icon: "flame",
  needsOverlayPlayer: true,
  command: { name: "hype", who: "everyone", cooldown: { globalSeconds: 30, userSeconds: 0 } },
  build: (o) => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "command.used", config: {} },
      { id: "announce", type: "twitch.announcement", config: { message: "HYPE! {{ event.name }} got the hype going!" } },
      { id: "show", type: "overlay.show_message", config: { ...player(o), text: "HYPE!", seconds: 5 } },
    ],
    edges: [
      { from: "trigger", to: "announce", kind: "next" },
      { from: "announce", to: "show", kind: "next" },
    ],
  }),
};

export const deathCounter: WorkflowTemplate = {
  slug: "death-counter",
  name: "Death counter",
  description: "You or a mod types !death. It adds 1 and the bot says the new count.",
  icon: "hash",
  needsOverlayPlayer: false,
  values: [{ scope: "channel", name: "Deaths", kind: "number" }],
  command: { name: "death", who: "moderator", cooldown: { globalSeconds: 0, userSeconds: 0 } },
  build: () => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "command.used", config: {} },
      { id: "count", type: "state.channel_update", config: { key: "deaths", action: "add", value: "1" } },
      { id: "tell", type: "command.answer", config: { message: "That's death number {{ state.deaths }}." } },
    ],
    edges: [
      { from: "trigger", to: "count", kind: "next" },
      { from: "count", to: "tell", kind: "next" },
    ],
  }),
};

export const checkIn: WorkflowTemplate = {
  slug: "check-in",
  name: "Viewer check-in",
  description: "Viewers type !checkin and see how many times they've been there. Once every 12 hours each.",
  icon: "medal",
  needsOverlayPlayer: false,
  values: [{ scope: "viewer", name: "Visits", kind: "number" }],
  command: { name: "checkin", who: "everyone", cooldown: { globalSeconds: 0, userSeconds: 43_200 } },
  build: () => ({
    schemaVersion: DEFINITION_SCHEMA_VERSION,
    nodes: [
      { id: "trigger", type: "command.used", config: {} },
      { id: "count", type: "state.viewer_update", config: { key: "visits", viewerId: "", action: "add", value: "1" } },
      {
        id: "tell",
        type: "command.answer",
        config: { message: "{{ event.name }} checked in. Visits so far: {{ viewer.visits }}." },
      },
    ],
    edges: [
      { from: "trigger", to: "count", kind: "next" },
      { from: "count", to: "tell", kind: "next" },
    ],
  }),
};

export const WORKFLOW_TEMPLATES: readonly WorkflowTemplate[] = [
  thankRaiders,
  welcomeSubs,
  celebrateCheers,
  channelPointClip,
  channelPointSound,
  hypeCommand,
  deathCounter,
  checkIn,
];

export function getTemplate(slug: string): WorkflowTemplate | undefined {
  return WORKFLOW_TEMPLATES.find((t) => t.slug === slug);
}
