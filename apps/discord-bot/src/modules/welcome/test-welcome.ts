import type { Guild, GuildMember } from "discord.js";
import { supabase } from "@repo/supabase";
import { getServerSettings, type DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { BotRefusalError } from "@/http/server-route";
import { BuiltMessageError } from "@/lib/built-message";
import { findBotMember, findMember } from "@/lib/find-member";
import { createOneAtATime } from "@/lib/one-at-a-time";
import { postAboutMember } from "./greeting";
import { boostPost, findPostSetup, leavePost, welcomePost, type MemberPost } from "./member-post";
import { POST_PROBLEMS, problemsOver } from "./problems";

const inWords = new Intl.ListFormat("en");
const alone = createOneAtATime();

const CHANNEL_GONE = "That channel is gone, or it isn't a text channel. Pick another one and save it.";

/** What the dashboard calls it. */
const NAMES = { welcome: "join message", leave: "leave message", boost: "boost message" } as const;

type PostOf = (settings: DiscordServerSettings) => MemberPost;
type Test = (guild: Guild, memberId: string | null) => Promise<{ channelId: string }>;

/**
 * Posts the saved join message as if this member just joined, also while it is
 * still off. It notifies nobody. Gives the channel it is in, or throws a
 * BotRefusalError with what the streamer can do about it.
 */
export const testWelcome: Test = (guild, memberId) => test(guild, memberId, welcomePost);

/** The same for the leave message, as if this member just left. */
export const testLeave: Test = (guild, memberId) => test(guild, memberId, leavePost);

/** And for the boost message, as if this member just boosted. */
export const testBoost: Test = (guild, memberId) => test(guild, memberId, boostPost);

async function test(guild: Guild, memberId: string | null, postOf: PostOf): Promise<{ channelId: string }> {
  const result = await alone(guild.id, () => run(guild, memberId, postOf));
  if (!result) throw new BotRefusalError("busy", "The bot is still posting the last test. Give it a moment.");
  return result;
}

async function run(guild: Guild, memberId: string | null, postOf: PostOf): Promise<{ channelId: string }> {
  // Read now: somebody who presses "test" has often just saved something.
  const settings = await getServerSettings(supabase, guild.id);
  if (!settings) throw new Error("A server without settings asked for a test");

  const post = postOf(settings);
  const name = NAMES[post.feature];
  const setup = await findPostSetup(guild, post);
  if ("problem" in setup) {
    if (setup.problem === "message_refused")
      throw new BotRefusalError(
        "design",
        "This message has a button that doesn't work in your server. Take it out, then save it again.",
      );
    if (setup.problem === "no_message")
      throw new BotRefusalError("not_found", `There is no ${name} yet. Write one and save it first.`);
    if (setup.problem === "no_channel")
      throw new BotRefusalError("channel", `Pick a channel for the ${name} and save it first.`);
    if (setup.problem === "channel_gone") throw new BotRefusalError("channel", CHANNEL_GONE);
    // Of a channel the bot can't see, Discord hides which permissions it has.
    const missing = setup.missing?.length ? inWords.format(setup.missing) : "View Channel";
    throw new BotRefusalError("channel", `The bot can't post in that channel. Give it ${missing} there.`);
  }

  const member = await whoToName(guild, memberId);
  const problem = await postAboutMember(setup.channel, member, setup.message, { feature: post.feature, isTest: true }).catch((error: unknown) => {
    // Says which part it is, like a picture that isn't in the media library.
    if (error instanceof BuiltMessageError) throw new BotRefusalError("design", error.message);
    throw error;
  });
  if (problem === "channel_gone") throw new BotRefusalError("channel", CHANNEL_GONE);
  if (problem === "missing_permission") {
    throw new BotRefusalError(
      "channel",
      `Discord doesn't let the bot post in #${setup.channel.name}. Check its permissions there.`,
    );
  }
  if (problem)
    throw new BotRefusalError(
      "design",
      "Discord doesn't take this message as it is. Check its texts, links and images, then save it again.",
    );
  await problemsOver({ guildId: guild.id, feature: post.feature }, POST_PROBLEMS);
  return { channelId: setup.channel.id };
}

/** Who the test is about. When they aren't in the server any more, it is about the bot itself. */
const whoToName = async (guild: Guild, memberId: string | null): Promise<GuildMember> =>
  (memberId && (await findMember(guild, memberId))) || findBotMember(guild);
