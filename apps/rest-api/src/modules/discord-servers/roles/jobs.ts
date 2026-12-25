import { env } from "@/env";
import { createIntervalJob } from "@/lib/interval-job";
import { checkRoles } from "@/modules/discord-servers/roles/check-roles";
import { workOnRoleGrants } from "@/modules/discord-servers/roles/grant-worker";
import { repairLiveRoles } from "@/modules/discord-servers/roles/live-role";
import { checkViewers } from "@/modules/discord-servers/roles/viewer-checks";

// The roles in the Discord servers of streamers. All null without the bot's
// token: nothing could be given or taken off then.
const withBot = <Job>(job: Job): Job | null => (env.DISCORD_BOT_TOKEN ? job : null);

/** Asks for the live roles that a stream event missed, and ends the ones it left behind. */
export const discordServerLiveRoles = withBot(
  createIntervalJob({
    name: "discord-server-live-roles",
    firstDelayMs: 25_000,
    intervalMs: 60_000,
    pass: repairLiveRoles,
    errorContext: "discord-servers.live-role-pass",
  }),
);

/** Asks Twitch what the linked viewers are. */
export const discordViewerChecks = withBot(
  createIntervalJob({
    name: "discord-viewer-checks",
    firstDelayMs: 15_000,
    intervalMs: 20_000,
    pass: checkViewers,
    errorContext: "discord-servers.viewer-checks-pass",
  }),
);

/** Puts the roles on and takes them off. */
export const discordRoleGrants = withBot(
  createIntervalJob({
    name: "discord-role-grants",
    firstDelayMs: 10_000,
    intervalMs: 20_000,
    pass: workOnRoleGrants,
    errorContext: "discord-servers.role-grants-pass",
  }),
);

/** Tells the streamer on the dashboard when a role they picked can't be given. */
export const discordRoleChecks = withBot(
  createIntervalJob({
    name: "discord-role-checks",
    firstDelayMs: 45_000,
    intervalMs: 60_000,
    pass: checkRoles,
    errorContext: "discord-servers.role-checks-pass",
  }),
);
