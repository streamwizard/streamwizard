import type { GuildMember, PartialGuildMember } from "discord.js";
import { readServerAccess } from "@/modules/servers/access";
import { agreedToRules } from "@/modules/workflows/members";
import { gotThroughRules, memberJoined, memberThroughRules } from "./arrivals";
import { beforeStop } from "./member-post";

// What the member events call for a streamer's server. Neither ever throws.

export function welcomeNewMember(member: GuildMember): Promise<void> {
  return beforeStop(async () => {
    const access = await readServerAccess(member.guild.id);
    if (access?.kind === "active") await memberJoined(member, access.server.settings);
  });
}

export async function welcomeAfterRules(
  before: Pick<GuildMember | PartialGuildMember, "pending">,
  after: GuildMember,
): Promise<void> {
  if (!gotThroughRules(before, after)) return;
  agreedToRules(after);
  await beforeStop(async () => {
    const access = await readServerAccess(after.guild.id);
    if (access?.kind === "active") await memberThroughRules(after, access.server.settings);
  });
}
