import { Events } from "discord.js";
import { inviteTracker } from "@/modules/invites/live-tracker";
import type { BotEvent } from "@/types/discord";

export default {
  name: Events.InviteDelete,
  execute(invite) {
    if (invite.guild) inviteTracker.linkDeleted(invite.guild.id, invite.code);
  },
} satisfies BotEvent<typeof Events.InviteDelete>;
