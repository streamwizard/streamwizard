import "server-only";

import type { LucideIcon } from "lucide-react";
import { DiscordApi } from "@repo/discord-api";
import { reportError } from "@repo/sentry";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { countLimitUsage, type LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { listProblems } from "@repo/supabase/queries/discord/servers/problems";
import type { DiscordServerState } from "@repo/supabase/queries/discord/servers/servers";
import { type DiscordServerFeature, type DiscordServerSettings, switchColumn } from "@repo/supabase/queries/discord/servers/settings";
import { getTicketSettings } from "@repo/supabase/queries/tickets/tickets";
import { DISCORD_FEATURES, type DiscordFeature } from "@/lib/discord/features";
import { missingPermissions } from "@/lib/discord/permissions";
import { otherProblemTexts, problemTexts } from "@/lib/discord/problems";
import { discordServerPath } from "@/lib/discord/tabs";
import { env } from "@/lib/env";
import { whyNotOn } from "./missing";

export interface FeatureRow {
  key: DiscordServerFeature;
  icon: LucideIcon;
  label: string;
  description: string;
  /** Its settings page. Null when the switch is all there is. */
  href: string | null;
  enabled: boolean;
  /** Why it can't go on yet. Null when it can. */
  missing: string | null;
  usage: LimitUsage | null;
  problems: string[];
  /** By the names Discord shows. */
  missingPermissions: string[];
}

export interface ServerOverview {
  features: FeatureRow[];
  /** About messages and commands, which have no switch. */
  otherProblems: string[];
  /** False: Discord didn't say what the bot may do, so nothing is known to be missing. */
  permissionsKnown: boolean;
}

/** What the bot may do in the server as a whole, or null when Discord doesn't say. */
async function readBotPermissions(guildId: string): Promise<string | null> {
  try {
    // Discord gives a bot the id of its app.
    return await new DiscordApi({ guildId, botToken: env.DISCORD_BOT_TOKEN }).members.getPermissions(env.DISCORD_CLIENT_ID);
  } catch (error) {
    reportError(error, "discord.overview.permissions", { guildId });
    return null;
  }
}

async function isOn(key: DiscordServerFeature, settings: DiscordServerSettings): Promise<boolean> {
  if (key !== "tickets") return settings[switchColumn(key)];
  return (await getTicketSettings(supabaseAdmin, settings.guild_id))?.enabled ?? false;
}

/** Everything the overview shows about a server that may start things. */
export async function loadServerOverview(
  { server, settings, limits }: DiscordServerState,
  features: readonly DiscordFeature[] = DISCORD_FEATURES,
): Promise<ServerOverview> {
  const owner = { guildId: server.guild_id, userId: server.user_id };
  const [botPermissions, problems, enabled, missing, usage] = await Promise.all([
    readBotPermissions(server.guild_id),
    listProblems(supabaseAdmin, server.guild_id),
    Promise.all(features.map(({ key }) => isOn(key, settings))),
    Promise.all(features.map((feature) => whyNotOn(feature, settings))),
    Promise.all(
      features.map(async ({ limit }) => limit && { used: await countLimitUsage(supabaseAdmin, owner, limit), allowed: limits[limit] }),
    ),
  ]);

  return {
    features: features.map(({ key, icon, label, description, tab }, index) => ({
      key,
      icon,
      label,
      description,
      href: tab ? discordServerPath(server.guild_id, tab) : null,
      enabled: enabled[index] ?? false,
      missing: missing[index] ?? null,
      usage: usage[index] ?? null,
      problems: problemTexts(problems, key),
      missingPermissions: botPermissions === null ? [] : missingPermissions(key, botPermissions),
    })),
    otherProblems: otherProblemTexts(problems),
    permissionsKnown: botPermissions !== null,
  };
}
