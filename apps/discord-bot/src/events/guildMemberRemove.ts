import { Events } from "discord.js";
import type { BotEvent } from "@/types/discord";
import { closeTicketsOfDepartedMember } from "@/lib/tickets";
import { mayFinish, readServerAccess } from "@/modules/servers/access";

// Whoever opened a ticket and left can't answer in it anymore. Servers that
// turned "close when the opener leaves" on get those tickets saved and closed.
// (What we counted about them goes in events/privacy/guildMemberRemove.ts. The leave itself is logged by events/server-log/memberLeft.ts.)
export default {
  name: Events.GuildMemberRemove,
  async execute(member) {
    const access = await readServerAccess(member.guild.id);
    if (!access || !mayFinish(access)) return;
    await closeTicketsOfDepartedMember(member.guild, member.id);
  },
} satisfies BotEvent<typeof Events.GuildMemberRemove>;
