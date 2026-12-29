import { anyMatches, checkAudience, hasFollowedLongEnough, hasSubTier } from "@repo/workflows/audience/check";
import type { UserRef } from "@repo/workflows/events/envelope";
import type { NeutralEventOf } from "@repo/workflows/events/types";
import type { Command, DiscordTwitchRole, DiscordWho } from "./schema";
import type { TwitchFacts } from "./twitch";

/** A Twitch account: the person's own one, or the one they connected to Discord. */
export type TwitchAccount = UserRef;

/** Somebody who uses a command, and what their platform says about them. */
export type CommandPerson =
  | { platform: "twitch"; name: string; message: NeutralEventOf<"stream.chat_message"> }
  | {
      platform: "discord";
      name: string;
      roleIds: readonly string[];
      /** The server is theirs. */
      isOwner: boolean;
      /** The Twitch account they connected, or null without one. Asked only when it matters. */
      twitchAccount(): Promise<TwitchAccount | null>;
    };

export type MayUse = "yes" | "no" | "not_linked";

// The same rules as in Twitch chat, for what Twitch tells about somebody who isn't in chat.
const ROLE_CHECKS: Record<DiscordTwitchRole, (twitch: TwitchFacts, userId: string, who: DiscordWho, now: number) => Promise<boolean>> = {
  follower: async (twitch, userId, who, now) => hasFollowedLongEnough(who, await twitch.followedAt(userId), now),
  subscriber: async (twitch, userId, who) => hasSubTier(who, await twitch.subTier(userId)),
  vip: (twitch, userId) => twitch.isVip(userId),
  moderator: (twitch, userId) => twitch.isModerator(userId),
  editor: (twitch, userId) => twitch.isEditor(userId),
};

async function mayUseInDiscord(
  who: DiscordWho,
  person: Extract<CommandPerson, { platform: "discord" }>,
  broadcasterId: string,
  twitch: TwitchFacts,
  now: number,
): Promise<MayUse> {
  if (who.everyone || person.isOwner || who.roleIds.some((id) => person.roleIds.includes(id))) return "yes";
  const account = await person.twitchAccount();
  if (!account) return who.twitchRoles.length > 0 ? "not_linked" : "no";
  if (account.id === broadcasterId) return "yes";
  return (await anyMatches(who.twitchRoles, (role) => ROLE_CHECKS[role](twitch, account.id, who, now))) ? "yes" : "no";
}

/** Whether somebody may use a command. The streamer always may. Throws when Twitch has to say it and doesn't answer. */
export async function mayUse(command: Command, person: CommandPerson, broadcasterId: string, twitch: TwitchFacts, now: number): Promise<MayUse> {
  if (person.platform === "discord") return mayUseInDiscord(command.discordWho, person, broadcasterId, twitch, now);
  const isStreamer = person.message.data.user.id === broadcasterId;
  // Also for the streamer: what they type in another channel of a shared chat is for the bot there.
  const rule = isStreamer ? { ...command.twitchWho, roles: ["everyone" as const], blockUsers: [] } : command.twitchWho;
  const { allowed } = await checkAudience(rule, person.message, twitch, now);
  return allowed ? "yes" : "no";
}
