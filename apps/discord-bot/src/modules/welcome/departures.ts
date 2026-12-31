import type { GuildBan, GuildMember, PartialGuildMember } from "discord.js";
import { TtlCache } from "@repo/ttl-cache";
import { readServerAccess } from "@/modules/servers/access";
import { postAboutMember } from "./greeting";
import { beforeStop, findPostSetup, leavePost, postInTurn, setPostProblem, type LeaveSettings } from "./member-post";

// Somebody left a streamer's server. A ban arrives as a leave too, with an
// event of its own right before or after it. The server doesn't say goodbye to
// somebody it banned. A kick only shows in the audit log, so it counts as leaving.

/** How long the ban of somebody who left can take to arrive. */
export const banWait = { ms: 1500 };

const banned = new TtlCache<true>({ ttlMs: 60_000, maxEntries: 5000 });
const keyOf = (guildId: string, userId: string) => `${guildId}:${userId}`;

export const noteBan = ({ guild, user }: Pick<GuildBan, "guild" | "user">): void => banned.set(keyOf(guild.id, user.id), true);

/** Posts the leave message. Never throws. */
export async function memberLeft(member: GuildMember | PartialGuildMember, settings: LeaveSettings, leftAt = Date.now()): Promise<void> {
  // Who still had to accept the rules wasn't welcomed either.
  if (!settings.leave_enabled || member.user.bot || member.pending) return;
  const { guild } = member;
  // Everybody waits at the same time, not one after the other.
  const banWouldBeKnown = Bun.sleep(banWait.ms);
  const post = leavePost(settings);
  await postInTurn(guild.id, post.feature, async () => {
    await banWouldBeKnown;
    if (banned.get(keyOf(guild.id, member.id))) return;
    const setup = await findPostSetup(guild, post);
    if ("problem" in setup) return setPostProblem(guild.id, post.feature, setup.problem, setup.missing);
    await setPostProblem(guild.id, post.feature, await postAboutMember(setup.channel, member, setup.message, { ...post, leftAt }));
  });
}

/** What the event calls. Never throws. */
export function sayGoodbye(member: GuildMember | PartialGuildMember): Promise<void> {
  const leftAt = Date.now();
  return beforeStop(async () => {
    const access = await readServerAccess(member.guild.id);
    if (access?.kind === "active") await memberLeft(member, access.server.settings, leftAt);
  });
}
