import { supabaseAdmin } from "@repo/supabase/next/admin";
import { countFiringAlertStates } from "@repo/supabase/queries/alerts/alerts";
import { countReaderCommentsToReview } from "@repo/supabase/queries/reader-comments/admin";
import { getOpenTicketCounts } from "@repo/supabase/queries/tickets/tickets";
import { countSharedForReview } from "@repo/supabase/queries/workflows/shared";
import { getDiscordContext } from "@/lib/discord/api";
import { homeEnv } from "@/lib/home-env";
import type { NavCounts } from "@/lib/nav/nav-counts-shared";

export async function countTicketsAwaitingStaff(): Promise<number> {
  const ctx = getDiscordContext();
  if (!ctx) return 0;
  return (await getOpenTicketCounts(supabaseAdmin, ctx.guildId)).awaitingStaff;
}

export async function countPendingWidgets(): Promise<number> {
  const { count, error } = await supabaseAdmin
    .from("overlay_widget_library_entries")
    .select("id", { count: "exact", head: true })
    .eq("is_approved", false);
  if (error) throw error;
  return count ?? 0;
}

export async function countReaderComments(): Promise<number> {
  const { data, error } = await countReaderCommentsToReview(supabaseAdmin);
  if (error) throw error;
  return data.waiting + data.reported;
}

/** Each counter fails on its own: a broken query shows 0, never takes the nav down. */
export async function getNavCounts(): Promise<NavCounts> {
  const [alerts, tickets, widgets, workflows, readerComments] = await Promise.allSettled([
    countFiringAlertStates(supabaseAdmin, homeEnv()),
    countTicketsAwaitingStaff(),
    countPendingWidgets(),
    countSharedForReview(supabaseAdmin),
    countReaderComments(),
  ]);
  const value = (result: PromiseSettledResult<number>, name: string) => {
    if (result.status === "fulfilled") return result.value;
    console.warn(`[web-admin] nav count "${name}" failed:`, result.reason instanceof Error ? result.reason.message : result.reason);
    return 0;
  };
  return {
    alerts: value(alerts, "alerts"),
    tickets: value(tickets, "tickets"),
    widgets: value(widgets, "widgets"),
    workflows: value(workflows, "workflows"),
    readerComments: value(readerComments, "reader-comments"),
  };
}
