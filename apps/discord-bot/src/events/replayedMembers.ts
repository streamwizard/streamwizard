import { Events } from "discord.js";
import { tellReplayedMembers } from "@/modules/members/replayed-members";
import type { BotEvent } from "../types/discord";

export default {
  name: Events.ClientReady,
  once: true,
  execute: tellReplayedMembers,
} satisfies BotEvent<typeof Events.ClientReady>;
