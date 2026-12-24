import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listProblems } from "@repo/supabase/queries/discord/servers/problems";
import { listStatChannels } from "@repo/supabase/queries/discord/servers/stat-channels";
import { getVoiceSettings, listVoiceHubs } from "@repo/supabase/queries/discord/voice";
import { problemTexts } from "@/lib/discord/problems";
import { fromTemplate, STAT_KINDS, type StatText } from "@/lib/discord/voice/stat-text";
import type { StatChannelForm } from "@/schemas/discord/stats";
import type { VoiceLobbyForm } from "@/schemas/discord/voice";

export interface LobbyRow {
  id: string;
  saved: VoiceLobbyForm;
  problems: string[];
}

export interface StatRow {
  id: string;
  channelId: string;
  saved: StatChannelForm;
  /** What the channel is called now. Null until the first number is in it. */
  shows: string | null;
  problems: string[];
}

export interface VoicePageData {
  lobbies: LobbyRow[];
  staffRoleIds: string[];
  stats: StatRow[];
  /** About the features as a whole. The rest stands next to its lobby or channel. */
  problems: { voice: string[]; stats: string[] };
}

const kindOf = (kind: string): StatChannelForm["kind"] => STAT_KINDS.find((known) => known.kind === kind)?.kind ?? "members";

export async function loadVoicePage(guildId: string): Promise<VoicePageData> {
  const [hubs, settings, stats, problems] = await Promise.all([
    listVoiceHubs(supabaseAdmin, guildId),
    getVoiceSettings(supabaseAdmin, guildId),
    listStatChannels(supabaseAdmin, guildId),
    listProblems(supabaseAdmin, guildId),
  ]);
  const about = (feature: "voice" | "stats", id: string) => problemTexts(problems.filter(({ subject_id }) => subject_id === id), feature);

  return {
    lobbies: hubs.map((hub) => ({
      id: hub.id,
      saved: {
        channelId: hub.lobby_channel_id,
        categoryId: hub.category_id,
        nameTemplate: hub.name_template,
        userLimit: hub.default_user_limit || null,
        remember: hub.remember_owner_settings,
      },
      problems: about("voice", hub.id),
    })),
    staffRoleIds: settings?.staff_role_ids ?? [],
    stats: stats.map(({ id, channel_id: channelId, kind, template, last_name: shows }) => {
      const text: StatText = fromTemplate(template);
      return { id, channelId, saved: { kind: kindOf(kind), ...text }, shows, problems: about("stats", id) };
    }),
    problems: { voice: about("voice", ""), stats: about("stats", "") },
  };
}
