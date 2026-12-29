import type { EmotePick } from "@repo/ui/overlay";

export interface EmoteSection {
  id: string;
  title: string;
  emotes: EmotePick[];
}

/** Providers the server can search across (BTTV needs a login, Twitch has no search). */
const SEARCH_PROVIDERS = [
  { id: "7tv", name: "7TV" },
  { id: "ffz", name: "FFZ" },
] as const;

export interface EmoteSearchResult {
  /** The providers that found something. */
  sections: EmoteSection[];
  /** Names of the providers that gave no answer, which isn't the same as finding nothing. */
  failed: string[];
}

/** Asks each provider for emotes named like `query` (2+ characters). Never rejects. */
export async function searchEmotes(query: string): Promise<EmoteSearchResult> {
  const answers = await Promise.all(
    SEARCH_PROVIDERS.map(async ({ id, name }) => {
      try {
        const res = await fetch(`/api/twitch/assets/emote_search?${new URLSearchParams({ provider: id, q: query })}`);
        if (!res.ok) return { name, section: null };
        const { emotes = [] } = (await res.json()) as { emotes?: EmotePick[] };
        return { name, section: { id: `search:${id}`, title: `Search · All of ${name}`, emotes } };
      } catch {
        return { name, section: null };
      }
    }),
  );
  return {
    sections: answers.flatMap(({ section }) => (section && section.emotes.length > 0 ? [section] : [])),
    failed: answers.flatMap(({ name, section }) => (section ? [] : [name])),
  };
}

/** What the picker says when a search ended without every provider, or null when all of them answered. */
export function searchFailureText(failed: string[]): string | null {
  return failed.length > 0 ? `Couldn't search ${failed.join(" and ")}. Try again in a minute.` : null;
}
