import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database } from "../../types/supabase";
import { fetchAllPages } from "../../lib/fetch-all-pages";
import { readByIds } from "../../lib/read-by-ids";
import { toTwitchLink } from "../../lib/twitch-link";
import type { UserIdentity } from "../users/identity";
import { planCounts } from "./plan-rule";
import { DISCORD_BOT_PRODUCT } from "./subscriptions";

type DBClient = SupabaseClient<Database>;

/** An account that was invited to use the Discord bot in its own servers, for staff. */
export interface DiscordBotAccount {
  userId: string;
  /** Null when the account has no profile. */
  name: string | null;
  /** Null when no Twitch channel is connected. */
  twitch: UserIdentity["twitch"];
  plan: {
    subscriptionId: string;
    planId: string;
    status: string;
    /** Whether it counts as a plan now. An invite keeps its status after its end date. */
    counts: boolean;
    /** Null: no end date. */
    endsAt: string | null;
    note: string | null;
    createdAt: string;
  };
  /** Servers the bot is in now for this account, the ones that count for the limit. */
  servers: number;
}

/** Everybody with a plan for the Discord bot, also one that is over. The newest is on top. */
export async function listDiscordBotAccounts(client: DBClient): Promise<DiscordBotAccount[]> {
  const subscriptions = await fetchAllPages((from, to) =>
    client
      .from("user_subscriptions")
      .select("id, user_id, plan_id, status, current_period_end, grant_note, created_at, plans!inner(product_id)")
      .eq("plans.product_id", DISCORD_BOT_PRODUCT)
      .order("created_at", { ascending: false })
      .order("id")
      .range(from, to),
  );

  const plans = new Map<string, DiscordBotAccount["plan"]>();
  for (const row of subscriptions) {
    const counts = planCounts(row.status, row.current_period_end);
    // Somebody with two plans is shown once, with the one that counts.
    const other = plans.get(row.user_id);
    if (other && (other.counts || !counts)) continue;
    plans.set(row.user_id, {
      subscriptionId: row.id,
      planId: row.plan_id,
      status: row.status,
      counts,
      endsAt: row.current_period_end,
      note: row.grant_note,
      createdAt: row.created_at,
    });
  }

  const [users, channels, servers] = await Promise.all([
    readByIds(plans.keys(), (ids) => client.from("users").select("id, name").in("id", ids)),
    readByIds(plans.keys(), (ids) =>
      client
        .from("integrations_twitch")
        .select("user_id, twitch_user_id, twitch_username, profile_image_url, broadcaster_type")
        .in("user_id", ids),
    ),
    fetchAllPages((from, to) =>
      client.from("discord_servers").select("guild_id, user_id").is("removed_at", null).order("guild_id").range(from, to),
    ),
  ]);
  const names = new Map(users.map((user) => [user.id, user.name]));
  const twitch = new Map(channels.map((channel) => [channel.user_id, toTwitchLink(channel)]));

  return [...plans].map(([userId, plan]) => ({
    userId,
    name: names.get(userId) ?? null,
    twitch: twitch.get(userId) ?? null,
    plan,
    servers: servers.filter((server) => server.user_id === userId).length,
  }));
}
