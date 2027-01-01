import { randomUUID } from "node:crypto";
import type { Guild } from "discord.js";
import { discordNonce } from "@repo/discord-api/nonce";
import { birthdayMentions, resolveBirthday } from "@repo/discord-message/birthday";
import { supabase } from "@repo/supabase";
import { getServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { BotRefusalError } from "@/http/server-route";
import { createOneAtATime } from "@/lib/one-at-a-time";
import { refuseTestPlace, refuseTestPost, whoToTestWith } from "@/modules/welcome/test-refusals";
import { factsOf } from "./celebrate";
import { postBirthday } from "./post";
import { birthdayMessage, findBirthdayChannel, setBirthdayProblem } from "./setup";

const alone = createOneAtATime();

/**
 * Posts the saved birthday message as if it is this member's birthday, also
 * while birthdays are still off. It notifies nobody, gives no role and doesn't
 * count as their birthday. Gives the channel it is in, or throws a
 * BotRefusalError with what the streamer can do about it.
 */
export async function testBirthday(guild: Guild, userId: string, memberId: string | null): Promise<{ channelId: string }> {
  const result = await alone(guild.id, () => run(guild, userId, memberId));
  if (!result) throw new BotRefusalError("busy", "The bot is still posting the last test. Give it a moment.");
  return result;
}

async function run(guild: Guild, userId: string, memberId: string | null): Promise<{ channelId: string }> {
  // Read now: somebody who presses "test" has often just saved something.
  const settings = await getServerSettings(supabase, guild.id);
  if (!settings) throw new Error("A server without settings asked for a test birthday");
  const message = birthdayMessage(settings);
  const setup = await findBirthdayChannel(guild, settings, message);
  if ("problem" in setup) {
    if (setup.problem === "no_birthday_channel") throw new BotRefusalError("channel", "Pick a channel for the birthday message and save it first.");
    throw refuseTestPlace(setup);
  }

  const facts = factsOf(guild, [await whoToTestWith(guild, memberId)]);
  const moment = randomUUID();
  const result = await postBirthday(
    setup.channel,
    { guild, userId },
    {
      message: resolveBirthday(message, facts),
      named: { line: birthdayMentions(facts).line, ping: [] },
      nonceOf: (index) => discordNonce("birthday-test", moment, String(index)),
    },
  );
  if (result.is === "unsure") throw result.cause;
  if (result.is === "refused") {
    if (result.error) throw new BotRefusalError("design", result.error.message);
    throw refuseTestPost(result.problem, setup.channel);
  }
  await setBirthdayProblem(guild.id, null);
  return { channelId: setup.channel.id };
}
