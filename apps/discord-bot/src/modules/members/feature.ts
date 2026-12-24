import type { Guild } from "discord.js";
import { client } from "@/lib/discord-client";
import type { BotFeature } from "@/modules/servers/feature";
import { inBackground } from "@/modules/workflows/hand-in";
import { somebodyLinked } from "@/modules/workflows/members";
import { addLinkedViewer } from "./just-linked";
import { compareMembers } from "./linked-viewers";

/** Just compared is often enough. A first pass also runs when the bot starts. */
const RECENT_MS = 10 * 60_000;
const compareAgain = async (guild: Guild): Promise<void> => compareMembers(guild, RECENT_MS);

/** Keeps track of which linked viewers are in a streamer's server. The listeners are in events/members. */
export const membersFeature: BotFeature = {
  name: "members",
  inOwnServer: false,
  inStreamerServers: "always",
  // Also after the plan ended: the roles people got are still taken off then.
  update: async (guild) => compareMembers(guild),
  // Its plan is back: who linked in the meantime wasn't added.
  start: compareAgain,
  viewerLinked: (discordUserId) =>
    addLinkedViewer(client, discordUserId, (guild) => inBackground("account linked", guild.id, () => somebodyLinked(guild, discordUserId))),
};

/** Roles for what people are on Twitch. rest-api gives them, to who is in the server as far as this knows. */
export const twitchRolesFeature: BotFeature = {
  name: "twitch roles",
  inOwnServer: false,
  inStreamerServers: "twitch_roles",
  start: compareAgain,
};
