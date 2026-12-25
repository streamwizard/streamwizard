import { DiscordApi, DiscordForbiddenError, DiscordUnknownGuildError } from "@repo/discord-api";
import type { InviteDetails } from "@repo/supabase/queries/discord/servers/invites";
import { type Guild, InviteFlags, PermissionFlagsBits } from "discord.js";
import { z } from "zod";
import { env } from "@/lib/env";
import type { Link } from "./link-uses";
import type { LinkList } from "./tracker";

/** What we use of an invite in Discord's list. */
const listedInvite = z.object({
  code: z.string().min(1),
  uses: z.number().int().nonnegative(),
  max_uses: z.number().int().nonnegative(),
  channel: z.object({ id: z.string() }).nullish(),
  inviter: z.object({ id: z.string() }).nullish(),
  created_at: z.string(),
  expires_at: z.string().nullish(),
  flags: z.number().int().optional(),
});

const toDetails = (invite: z.infer<typeof listedInvite>): InviteDetails => ({
  code: invite.code,
  uses: invite.uses,
  channelId: invite.channel?.id ?? null,
  inviterDiscordUserId: invite.inviter?.id ?? null,
  maxUses: invite.max_uses,
  createdAt: invite.created_at,
  expiresAt: invite.expires_at ?? null,
});

/** A link for a guest in a voice channel. Guests don't become members, so they aren't in the count. */
const isForGuests = (invite: z.infer<typeof listedInvite>): boolean => ((invite.flags ?? 0) & InviteFlags.IsGuestInvite) !== 0;

/** Asks Discord for all links of a server with their use counts. Throws when there is no usable answer. */
export async function listLinks(guild: Guild): Promise<LinkList> {
  // Known to be missing: Discord doesn't have to say it again with every join.
  if (guild.members.me?.permissions.has(PermissionFlagsBits.ManageGuild) === false) return "not_allowed";

  const { invites } = new DiscordApi({ guildId: guild.id, botToken: env.DISCORD_BOT_TOKEN });
  try {
    const [listed, vanity] = await Promise.all([invites.list(), guild.vanityURLCode ? invites.getVanity() : null]);
    const links = z.array(listedInvite).parse(listed).filter((invite) => !isForGuests(invite)).map(toDetails);
    if (vanity) links.push(ownAddress(vanity));
    return { links: new Map(links.map((link) => [link.code, link])) };
  } catch (error) {
    if (error instanceof DiscordForbiddenError) return "not_allowed";
    if (error instanceof DiscordUnknownGuildError) return "not_in_server";
    throw error;
  }
}

/** The server's own address (discord.gg/name). Discord counts it apart from the other links. */
const ownAddress = ({ code, uses }: { code: string; uses: number }): Link => ({
  code,
  uses,
  vanity: true,
  channelId: null,
  inviterDiscordUserId: null,
  maxUses: null,
  createdAt: null,
  expiresAt: null,
});
