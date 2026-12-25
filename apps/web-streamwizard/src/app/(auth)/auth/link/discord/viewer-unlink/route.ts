import { startRoute } from "@/server/discord/viewer-link/routes";

/** A viewer goes to Discord to show who they are, before they disconnect their Twitch account. */
export const GET = startRoute("unlink");
