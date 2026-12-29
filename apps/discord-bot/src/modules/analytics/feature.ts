import type { BotFeature } from "@/modules/servers/feature";
import { beginHistory } from "./history";
import { memberNamesRoute } from "./member-names";
import { forgetCountedChannels } from "./where";

/** Adds up how busy a server is. The listeners are in events, the job that saves it in jobs.ts, and the days before it started in history.ts. */
export const analyticsFeature: BotFeature = {
  name: "analytics",
  inOwnServer: false,
  inStreamerServers: "analytics",
  serverRoutes: [memberNamesRoute],
  forget: forgetCountedChannels,
  start: beginHistory,
};

/** How much somebody writes and talks, for that member. Our own server counts it its own way (lib/activity). */
export const memberNumbersFeature: BotFeature = {
  name: "member numbers",
  inOwnServer: true,
  inStreamerServers: "analytics_members",
  commands: ["privacy", "rank"],
};

/** The most active members, for everybody in the server. */
export const leaderboardFeature: BotFeature = {
  name: "leaderboard",
  inOwnServer: true,
  inStreamerServers: "analytics_leaderboard",
  commands: ["leaderboard"],
};
