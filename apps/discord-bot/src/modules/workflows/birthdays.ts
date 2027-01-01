import type { GuildMember } from "discord.js";
import { supabase } from "@repo/supabase";
import { getViewerLink } from "@repo/supabase/queries/discord/servers/viewers";
import { memberBirthday } from "@repo/workflows/events/discord";
import { readServerAccess } from "@/modules/servers/access";
import { handIn, inBackground } from "./hand-in";
import { knownTriggers, triggersIn } from "./live-triggers";
import { serverMay } from "./limits";
import { workflowServer } from "./server";

const BIRTHDAY = "discord.member_birthday";

/** It is somebody's birthday, and the server was told. Once a year per person: the event's id is made of the year. Never throws. */
export function somebodyHasBirthday({ guild, id, displayName }: GuildMember, year: number): void {
  inBackground("birthday", guild.id, async () => {
    const server = workflowServer(guild.id, await readServerAccess(guild.id));
    if (!server || triggersIn(server, await knownTriggers(), BIRTHDAY).length === 0 || !serverMay(guild.id, BIRTHDAY)) return;
    const link = await getViewerLink(supabase, { discordUserId: id });
    await handIn(
      server,
      memberBirthday({
        broadcasterId: server.broadcasterId,
        server: { id: guild.id, name: guild.name },
        member: { id, name: displayName },
        user: link && { id: link.twitch_user_id, login: link.twitch_login, name: link.twitch_display_name },
        year,
        at: new Date(),
      }),
    );
  });
}
