import "server-only";

import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listBuiltMessages } from "@repo/supabase/queries/discord/built-messages";
import { listMessageSchedules } from "@repo/supabase/queries/discord/servers/message-schedules";
import type { DiscordServerState } from "@repo/supabase/queries/discord/servers/servers";
import type { DiscordServerSettings } from "@repo/supabase/queries/discord/servers/settings";
import { getTwitchUsernameByUserId } from "@repo/supabase/queries/users/user";
import type { ModulePart } from "@/components/discord/module-card";
import { type MessageStatus, messageStatus } from "@/lib/discord/messages/design";
import { startMessage } from "@/lib/discord/messages/starting-points";
import type { MessageSummary } from "@/lib/discord/messages/view";
import { RULES_PAGE } from "@/lib/discord/pages";
import { loadMessagePage, type MessagePageData } from "@/server/discord/messages/load";
import { getRules } from "./rules";

const STATES: Record<MessageStatus, string> = { draft: "Not posted", partly: "Partly posted", posted: "Posted", changed: "Posted" };

/** The rules as one line on the overview. */
export async function loadRulesPart(settings: DiscordServerSettings): Promise<ModulePart> {
  const rules = await getRules(settings);
  const status = rules && messageStatus(rules);
  return {
    page: RULES_PAGE,
    label: "Rules",
    state: status ? STATES[status] : "Not set up",
    works: status === "posted" || status === "changed",
    problems: [],
  };
}

export interface RulesPage extends Pick<MessagePageData, "posted" | "streamerName"> {
  /** Null: no rules yet. */
  summary: MessageSummary | null;
  /** What is saved, or our own rules to start from. */
  saved: Pick<MessagePageData["saved"], "channelId" | "message">;
  /** Messages that can become the rules, while there are none. */
  others: { id: string; name: string }[];
}

/** Everything the page of the rules shows. */
export async function loadRulesPage(access: DiscordServerState): Promise<RulesPage> {
  const { server, settings } = access;
  const page = settings.rules_message_id && (await loadMessagePage(access, settings.rules_message_id));
  if (page) {
    const { summary, saved, posted, streamerName } = page;
    return { summary, saved: { channelId: saved.channelId, message: saved.message }, posted, streamerName, others: [] };
  }

  const [streamerName, rows, times] = await Promise.all([
    getTwitchUsernameByUserId(supabaseAdmin, server.user_id),
    listBuiltMessages(supabaseAdmin, server.guild_id),
    listMessageSchedules(supabaseAdmin, server.guild_id),
  ]);
  return {
    summary: null,
    saved: { channelId: null, message: startMessage("rules").message },
    posted: null,
    streamerName,
    // One that goes out at set times has no single place for the button.
    others: rows.filter(({ id }) => !times.some((time) => time.message_id === id)).map(({ id, name }) => ({ id, name })),
  };
}
