import { startRoute } from "@/server/discord/viewer-link/routes";

/** A viewer goes to Discord to connect their Twitch account. */
export const GET = startRoute("link");
