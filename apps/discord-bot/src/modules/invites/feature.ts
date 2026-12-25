import { getServerAccess, mayStart } from "@/modules/servers/access";
import type { BotFeature } from "@/modules/servers/feature";
import { inviteTracker } from "./live-tracker";
import { countMissedLeaves } from "./missed-leaves";
import { forgetInviteProblems } from "./problems";

/** Counts who comes in through which invite link, and whether they stay. The listeners are in events/invites. */
export const invitesFeature: BotFeature = {
  name: "invites",
  inOwnServer: false,
  inStreamerServers: "invites",
  // Not the counts: this runs after every save, and people may be waiting for their answer.
  forget: forgetInviteProblems,
  async update(guild) {
    // Off: nothing new is counted. What was counted stays, and leaves go on being counted.
    if (!mayStart(await getServerAccess(guild.id), "invites")) inviteTracker.forget(guild.id);
    countMissedLeaves(guild);
  },
  async start(guild) {
    // Without waiting: other servers are in line behind this one.
    void inviteTracker.refresh(guild.id);
  },
};
