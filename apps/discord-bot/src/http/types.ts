import type { Client, Guild } from "discord.js";

/** Hono env for the routes of our own server. `guild` is set by the guild middleware. */
export type AppEnv = {
  Variables: {
    guild: Guild;
  };
};

/** Hono env for the routes of streamers' servers. `client` is there once the bot is connected. */
export type StreamerEnv = {
  Variables: {
    client: Client<true>;
  };
};
