import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listAlertTargets } from "@repo/supabase/queries/discord/servers/alerts";
import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { listProblems } from "@repo/supabase/queries/discord/servers/problems";
import { getUserIdentity } from "@repo/supabase/queries/users/identity";
import { type AlertChannel, type SavedAlert, toSavedAlert } from "@/lib/discord/alerts/alert";
import { problemTexts } from "@/lib/discord/problems";
import type { ActiveServer } from "@/server/discord/servers/page";

export interface AlertsPage {
  /** The streamer's channel on Twitch. Null without one. */
  ownChannel: AlertChannel | null;
  /** Null until it is set up. */
  own: SavedAlert | null;
  others: SavedAlert[];
  /** Of the other streamers. The own channel doesn't count. */
  usage: LimitUsage;
  /** About the alerts as a whole, not about one of them. */
  problems: string[];
}

async function readOwnChannel({ server, broadcasterId }: ActiveServer): Promise<AlertChannel | null> {
  const twitch = broadcasterId ? (await getUserIdentity(supabaseAdmin, { userId: server.user_id }))?.twitch : null;
  return twitch ? { broadcasterId: twitch.userId, login: twitch.username.toLowerCase(), name: twitch.username, avatarUrl: twitch.profileImageUrl } : null;
}

export async function loadAlertsPage(access: ActiveServer): Promise<AlertsPage> {
  const guildId = access.server.guild_id;
  const [ownChannel, targets, problems] = await Promise.all([
    readOwnChannel(access),
    listAlertTargets(supabaseAdmin, guildId),
    listProblems(supabaseAdmin, guildId),
  ]);
  const about = (subjectId: string) => problemTexts(problems.filter((problem) => problem.subject_id === subjectId), "alerts");
  const saved = targets.map((target) => ({ isOwn: target.is_own, alert: toSavedAlert(target, about(target.id)) }));
  const others = saved.filter(({ isOwn }) => !isOwn).map(({ alert }) => alert);
  return {
    ownChannel,
    own: saved.find(({ isOwn }) => isOwn)?.alert ?? null,
    others,
    usage: { used: others.length, allowed: access.limits.max_alert_targets },
    problems: about(""),
  };
}
