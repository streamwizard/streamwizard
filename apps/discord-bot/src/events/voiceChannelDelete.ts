import { Events } from "discord.js";
import { lobbyPartGone } from "@/modules/voice/server-update";
import { forgetChannel } from "../lib/voice/channel";
import { getTempChannel } from "../lib/voice/store";
import type { BotEvent } from "../types/discord";

// A temp channel deleted by hand (its owner has Manage Channels on it, and
// staff can always) never empties through a voice change, so its row would
// outlive it until the next restart. A lobby or its category can go too: the
// streamer hears about that on their dashboard.
export default {
  name: Events.ChannelDelete,
  async execute(channel) {
    if (channel.isDMBased()) return;
    if (getTempChannel(channel.id)) await forgetChannel(channel.guild.id, channel.id);
    else await lobbyPartGone(channel.guild, channel.id);
  },
} satisfies BotEvent<typeof Events.ChannelDelete>;
