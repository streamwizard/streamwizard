import { reportError } from "@repo/sentry";
import { supabase } from "@repo/supabase";
import { clearProblems, listProblems, reportProblem } from "@repo/supabase/queries/discord/servers/problems";
import { TtlCache } from "@repo/ttl-cache";

/**
 * What a streamer has to put right for voice channels, by its code in
 * discord_server_problems. The subject is the lobby (the id of its
 * discord_voice_hubs row), except for cannot_delete, which has none.
 */
export type VoiceProblemCode =
  // The lobby makes no channels until this is over.
  | "lobby_missing"
  | "over_limit"
  | "missing_permission"
  | "category_full"
  | "server_full"
  | "slowed_down"
  // Channels are made, but not all of it works.
  | "missing_extras"
  | "category_missing"
  | "category_permissions"
  // A channel stays although it is empty.
  | "cannot_delete";

export interface VoiceProblem {
  code: VoiceProblemCode;
  /** For staff, and for a code the dashboard has no text for yet. */
  detail: string;
}

const STOPS_LOBBY: ReadonlySet<VoiceProblemCode> = new Set([
  "lobby_missing",
  "over_limit",
  "missing_permission",
  "category_full",
  "server_full",
  "slowed_down",
]);

export const stopsLobby = (problems: readonly VoiceProblem[]): boolean => problems.some(({ code }) => STOPS_LOBBY.has(code));

/** The subject of a problem that isn't about one lobby. */
export const WHOLE_SERVER = "";

/** A problem that stays is written again this often, so the dashboard knows it is still there. */
const SAY_AGAIN_MS = 10 * 60_000;

interface KnownProblem {
  subjectId: string;
  code: string;
  detail: string | null;
  /** When it was written last, in ms. */
  at: number;
}

/** The voice problems each server has in the database, so a busy lobby doesn't write the same one for everybody who joins. */
const known = new TtlCache<Map<string, KnownProblem>>({ ttlMs: 5 * 60_000 });

const keyOf = (subjectId: string, code: string) => `${subjectId}:${code}`;

async function loadKnown(guildId: string): Promise<Map<string, KnownProblem>> {
  const rows = (await listProblems(supabase, guildId)).filter((row) => row.feature === "voice");
  return new Map(
    rows.map((row) => [
      keyOf(row.subject_id, row.code),
      { subjectId: row.subject_id, code: row.code, detail: row.detail, at: Date.parse(row.last_seen_at) },
    ]),
  );
}

/** After the switch or a lobby was saved: the dashboard may have cleared some. */
export const forgetKnownProblems = (guildId: string): void => known.delete(guildId);

/**
 * Makes the dashboard show exactly these problems for the subjects in `now`:
 * new ones are added, the ones that are over go away. With `everything` the
 * subjects that aren't in `now` have no problems left either. Never throws: a
 * problem that can't be written down doesn't stop what it is about.
 */
export async function showVoiceProblems(
  guildId: string,
  now: ReadonlyMap<string, readonly VoiceProblem[]>,
  { everything = false }: { everything?: boolean } = {},
): Promise<void> {
  try {
    const before = (await known.fetch(guildId, () => loadKnown(guildId))) ?? new Map<string, KnownProblem>();

    for (const [subjectId, problems] of now) {
      for (const { code, detail } of problems) {
        const key = keyOf(subjectId, code);
        const last = before.get(key);
        if (last && last.detail === detail && Date.now() - last.at < SAY_AGAIN_MS) continue;
        await reportProblem(supabase, { guildId, feature: "voice", code, subjectId, detail });
        before.set(key, { subjectId, code, detail, at: Date.now() });
      }
    }

    for (const [key, { subjectId, code }] of before) {
      const current = now.get(subjectId);
      const over = current ? !current.some((problem) => problem.code === code) : everything;
      if (!over) continue;
      await clearProblems(supabase, { guildId, feature: "voice", subjectId, code });
      before.delete(key);
    }
  } catch (error) {
    reportError(error, "discord-bot voice: problems", { guildId });
  }
}
