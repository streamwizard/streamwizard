import { Events } from "discord.js";
import { readServerAccess } from "@/modules/servers/access";
import { serverChanged } from "@/modules/servers/dashboard-signal";
import { checkManagerAfterServerChange } from "@/modules/servers/lifecycle/manager-check";
import { saveServerDetails } from "@/modules/servers/lifecycle/server-details";
import type { BotEvent } from "@/types/discord";

// A streamer's server got another name, icon or owner.
export default {
  name: Events.GuildUpdate,
  async execute(oldGuild, newGuild) {
    const access = await readServerAccess(newGuild.id);
    if (access?.kind !== "active" && access?.kind !== "ended") return;
    await saveServerDetails(newGuild, access.server.server);
    serverChanged(newGuild.id);
    if (oldGuild.ownerId !== newGuild.ownerId) await checkManagerAfterServerChange(newGuild);
  },
} satisfies BotEvent<typeof Events.GuildUpdate>;
