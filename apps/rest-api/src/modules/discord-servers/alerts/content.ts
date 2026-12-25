import { liveAlertInput, type LiveAlertInput } from "@repo/discord-message/alerts";
import { reportError } from "@repo/sentry";
import type { DiscordAlertTarget } from "@repo/supabase/queries/discord/servers/alerts";
import { TtlCache } from "@repo/ttl-cache";
import { TwitchApi } from "@repo/twitch-api";
import type { LiveStream } from "@/modules/discord-servers/alerts/stream";

const DAY_MS = 24 * 60 * 60_000;
const covers = new TtlCache<string>({ ttlMs: DAY_MS, negativeTtlMs: DAY_MS, maxEntries: 5_000 });

/** Twitch's address of a category's cover, or null. A post is fine without one, so a lookup that fails only leaves it out. */
async function coverOf(categoryId: string | null): Promise<string | null> {
  if (!categoryId) return null;
  try {
    return await covers.fetch(categoryId, async () => (await new TwitchApi().search.lookupGame(categoryId))?.box_art_url ?? null);
  } catch (error) {
    reportError(error, "discord-servers.alert-cover");
    return null;
  }
}

/** What the message of a stream that is on says in one server. */
export async function alertContent(target: DiscordAlertTarget, stream: LiveStream): Promise<LiveAlertInput> {
  return liveAlertInput(
    {
      login: stream.login,
      name: stream.name,
      avatarUrl: target.avatar_url,
      title: stream.title,
      game: stream.category,
      boxArtUrl: await coverOf(stream.categoryId),
      startedAt: stream.startedAt,
    },
    target.text,
  );
}
