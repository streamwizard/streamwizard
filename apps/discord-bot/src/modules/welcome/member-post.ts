import type { Guild } from "discord.js";
import { parseBuiltMessage, type BuiltMessage } from "@repo/discord-message";
import { reportError } from "@repo/sentry";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import type { MessageChannel } from "@/lib/channel-checks";
import { neededFor } from "./greeting";
import { findPostPlace } from "./post-place";
import { POST_PROBLEMS, problemsOver, showProblem, type Problem } from "./problems";

// What the join, leave and boost messages of a streamer's server have in
// common: a saved design, one channel, what can be wrong with those, and one
// message at a time.

/** The switch in the settings, and what its problems are filed under. */
export type MemberPostFeature = "welcome" | "leave" | "boost";

export interface MemberPost {
  feature: MemberPostFeature;
  isOn: boolean;
  channelId: string | null;
  /** The design as it is saved. */
  message: unknown;
  /** More texts for it. Each time one of them, or the one in the design. */
  texts: readonly string[];
}

export type WelcomeSettings = Pick<DiscordServerSettings, "welcome_enabled" | "welcome_channel_id" | "welcome_message" | "welcome_texts">;
export type LeaveSettings = Pick<DiscordServerSettings, "leave_enabled" | "leave_channel_id" | "leave_message" | "leave_texts">;
export type BoostSettings = Pick<DiscordServerSettings, "boost_enabled" | "boost_channel_id" | "boost_message" | "boost_texts">;

export const welcomePost = (settings: WelcomeSettings): MemberPost => ({
  feature: "welcome",
  isOn: settings.welcome_enabled,
  channelId: settings.welcome_channel_id,
  message: settings.welcome_message,
  texts: settings.welcome_texts,
});
export const leavePost = (settings: LeaveSettings): MemberPost => ({
  feature: "leave",
  isOn: settings.leave_enabled,
  channelId: settings.leave_channel_id,
  message: settings.leave_message,
  texts: settings.leave_texts,
});

export const boostPost = (settings: BoostSettings): MemberPost => ({
  feature: "boost",
  isOn: settings.boost_enabled,
  channelId: settings.boost_channel_id,
  message: settings.boost_message,
  texts: settings.boost_texts,
});

export type PostSetup =
  | { channel: MessageChannel; message: BuiltMessage }
  | { problem: Problem; missing?: string[] };

/** The saved message and its channel, when both can be used right now. Throws when Discord doesn't say. */
export async function findPostSetup(guild: Guild, post: MemberPost): Promise<PostSetup> {
  const message = parseBuiltMessage(post.message);
  if (!message || message.elements.length === 0) return { problem: "no_message" };
  // Those are for StreamWizard's own server, as in modules/messages.
  if (
    message.elements.some(
      (element) => element.type === "buttons" && element.buttons.some((button) => button.kind === "action"),
    )
  ) {
    return { problem: "message_refused" };
  }
  if (!post.channelId) return { problem: "no_channel" };
  const place = await findPostPlace(guild, post.channelId, neededFor(message));
  return "channel" in place ? { channel: place.channel, message } : place;
}

/** What is wrong with it now, for the dashboard. Null: nothing. */
export async function setPostProblem(
  guildId: string,
  feature: MemberPostFeature,
  problem: Problem | null,
  missing?: string[],
): Promise<void> {
  const place = { guildId, feature };
  if (problem) await showProblem(place, problem, missing);
  await problemsOver(place, POST_PROBLEMS, problem);
}

/** For the dashboard: says what keeps the message from working before it is needed. */
export async function checkPost(guild: Guild, post: MemberPost): Promise<void> {
  if (!post.isOn) return;
  const setup = await findPostSetup(guild, post);
  // That Discord takes the message only shows when one is sent.
  if ("problem" in setup) await setPostProblem(guild.id, post.feature, setup.problem, setup.missing);
  else await problemsOver({ guildId: guild.id, feature: post.feature }, POST_PROBLEMS, "message_refused");
}

/** Discord takes about one message a second in a channel. In a rush, whoever comes after this many gets none. */
const MAX_WAITING = 20;

/** Per server and feature, the messages that still have to go out, one after the other. */
const lines = new Map<string, { last: Promise<void>; waiting: number }>();

/** What may still post a message: it waits for its turn, or looks something up first. */
const going = new Set<Promise<void>>();

/** The bot doesn't stop before this is done. Nothing else remembers these messages. */
export function beforeStop(work: () => Promise<void>): Promise<void> {
  const started = work();
  going.add(started);
  const over = () => void going.delete(started);
  started.then(over, over);
  return started;
}

/** For the stop of the bot. */
export async function finishMemberPosts(): Promise<void> {
  while (going.size > 0) await Promise.allSettled([...going]);
}

/** Posts one after the other. Never throws. */
export function postInTurn(guildId: string, feature: MemberPostFeature, post: () => Promise<void>): Promise<void> {
  const key = `${feature}:${guildId}`;
  const line = lines.get(key) ?? { last: Promise.resolve(), waiting: 0 };
  if (line.waiting >= MAX_WAITING) return Promise.resolve();
  line.waiting++;
  lines.set(key, line);
  line.last = line.last
    .then(post)
    .catch((error: unknown) => reportError(error, `discord-bot ${feature}: post`, { guildId }))
    .finally(() => {
      line.waiting--;
      if (line.waiting === 0) lines.delete(key);
    });
  const { last } = line;
  return beforeStop(() => last);
}
