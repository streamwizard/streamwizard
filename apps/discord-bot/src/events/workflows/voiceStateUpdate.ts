import { Events } from "discord.js";
import { hearVoice } from "@/modules/workflows/voice";
import type { BotEvent } from "@/types/discord";

// Somebody joins, leaves or moves between voice channels.
export default {
  name: Events.VoiceStateUpdate,
  execute: hearVoice,
} satisfies BotEvent<typeof Events.VoiceStateUpdate>;
