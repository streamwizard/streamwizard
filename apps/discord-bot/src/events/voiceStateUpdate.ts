import { Events } from "discord.js";
import { handleVoiceStateUpdate } from "@/lib/activity/activity-tracker";
import { handleTempVoiceState } from "../lib/voice/lifecycle";
import { isOwnServer } from "@/modules/servers/access";
import type { BotEvent } from "../types/discord";

// Two independent consumers of every voice change: voice time tracking (our own
// server only), and join-to-create channels. Neither waits for the other, so a slow channel
// create never delays a session, and the move into a new channel reaches the
// tracker as its own voice change.
export default {
  name: Events.VoiceStateUpdate,
  async execute(oldState, newState) {
    void handleTempVoiceState(oldState, newState);
    if (await isOwnServer(newState.guild.id)) void handleVoiceStateUpdate(oldState, newState);
  },
} satisfies BotEvent<typeof Events.VoiceStateUpdate>;
