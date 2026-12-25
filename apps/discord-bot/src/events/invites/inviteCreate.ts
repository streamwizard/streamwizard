import { Events } from "discord.js";
import { inviteMade } from "@/modules/invites/invite-event";
import type { BotEvent } from "@/types/discord";

export default {
  name: Events.InviteCreate,
  execute: inviteMade,
} satisfies BotEvent<typeof Events.InviteCreate>;
