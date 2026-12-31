import { getServerAccess, mayStart } from "@/modules/servers/access";
import type { BotFeature } from "@/modules/servers/feature";
import { forgetLinkExtras } from "./link-extras";
import { checkLinkRoles } from "./link-role";
import { inviteTracker } from "./live-tracker";
import { countMissedLeaves } from "./missed-leaves";
import { forgetInviteProblems } from "./problems";

/** Counts who comes in through which invite link, and whether they stay. A link can also give a role, or have its own welcome text. The listeners are in events/invites. */
export const invitesFeature: BotFeature = {
  name: "invites",
  inOwnServer: false,
  inStreamerServers: "invites",
  // Not the counts: this runs after every save, and people may be waiting for their answer.
  forget(guildId) {
    forgetInviteProblems(guildId);
    forgetLinkExtras(guildId);
  },
  async update(guild) {
    // Off: nothing new is counted. What was counted stays, and leaves go on being counted.
    const access = await getServerAccess(guild.id);
    const isOn = mayStart(access, "invites");
    if (!isOn) inviteTracker.forget(guild.id);
    countMissedLeaves(guild);
    if (isOn && access.kind === "active") await checkLinkRoles(guild, access.server.settings.live_role_id);
  },
  async start(guild) {
    // Without waiting: other servers are in line behind this one.
    void inviteTracker.refresh(guild.id);
  },
};
