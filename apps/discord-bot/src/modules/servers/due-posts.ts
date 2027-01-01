import type { Client, Guild } from "discord.js";
import { startWorkLoop, type WorkLoop } from "@repo/work-loop";
import { getServerAccess, type StreamerServerAccess } from "./access";

// For what goes out in streamers' servers at a set time. Every round claims
// what is due in the database. What isn't finished when the bot stops comes
// back after a minute, for this bot or the next one.

/** How many are sent at the same moment. A slow server only holds up its own place. */
const SENT_AT_ONCE = 8;
const STOP_MS = 5000;

/** Null when the bot can't post there right now: Discord has an outage in that server, or it was added or ended a moment ago. */
export async function findPostingServer(client: Client<true>, guildId: string): Promise<{ guild: Guild; server: StreamerServerAccess["server"] } | null> {
  const access = await getServerAccess(guildId);
  const guild = client.guilds.cache.get(guildId);
  return access.kind === "active" && guild?.available ? { guild, server: access.server } : null;
}

export interface DuePosts<Post extends { guild_id: string }> {
  roundMs: number;
  claim(): Promise<Post[]>;
  /** One that fails doesn't stop the others. Its claim runs out, and then it is tried again. */
  send(client: Client<true>, post: Post): Promise<void>;
  report(error: unknown, guildId?: string): void;
}

/** The rounds of one kind of post. */
export function createDuePosts<Post extends { guild_id: string }>({ roundMs, claim, send, report }: DuePosts<Post>) {
  let loop: WorkLoop | null = null;

  /** One round. */
  async function sendDue(client: Client<true>, signal: AbortSignal): Promise<void> {
    const left = (await claim()).values();
    const sendOneByOne = async () => {
      for (const post of left) {
        if (signal.aborted) return;
        try {
          await send(client, post);
        } catch (error) {
          report(error, post.guild_id);
        }
      }
    };
    await Promise.all(Array.from({ length: SENT_AT_ONCE }, sendOneByOne));
  }

  return {
    sendDue,
    /** Once the bot is connected. A second call does nothing. */
    start(client: Client<true>): void {
      loop ??= startWorkLoop({ intervalMs: roundMs, pass: (signal) => sendDue(client, signal), onError: (error) => report(error) });
    },
    /** Resolves when what was being sent is done. One that Discord holds up longer than 5 seconds is left for the next bot. */
    async stop(): Promise<void> {
      const stopped = loop?.stop();
      loop = null;
      if (stopped) await Promise.race([stopped, Bun.sleep(STOP_MS)]);
    },
  };
}
