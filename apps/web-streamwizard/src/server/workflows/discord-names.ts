import "server-only";

import { DiscordChannelType } from "@repo/discord-api";
import { supabaseAdmin } from "@repo/supabase/next/admin";
import { listActiveServers } from "@repo/supabase/queries/discord/servers/servers";
import { getStep } from "@repo/workflows/catalog/registry";
import type { WorkflowDefinition } from "@repo/workflows/definition/schema";
import type { PreviewAction } from "@repo/workflows/try-it-preview";
import { lookAtServer } from "./discord-lists";
import { discordPicks } from "./discord-picks";

/**
 * What a test will do, with the names of the streamer's own channels, forums,
 * tags and roles in it. The catalog only knows their ids, so it says "A role in
 * your Discord server", and that stays when Discord doesn't give us the name.
 */
export async function withDiscordNames(userId: string, definition: WorkflowDefinition, actions: PreviewAction[]): Promise<PreviewAction[]> {
  // Nobody gets a ping in a test, so the role to ping stays out of it.
  const picks = discordPicks(definition).filter(({ nodeId, input }) => input !== "discord_ping" && actions.some((action) => action.nodeId === nodeId));
  if (picks.length === 0) return actions;

  const names = new Map<string, string>();
  for (const { server } of await listActiveServers(supabaseAdmin, { userId })) {
    names.set(server.guild_id, server.name);
    const look = await lookAtServer(userId, server.guild_id);
    if (look.status !== "ready") continue;
    for (const channel of look.lists.channels) {
      names.set(channel.id, channel.type === DiscordChannelType.GuildForum ? channel.name : `#${channel.name}`);
      for (const tag of channel.available_tags ?? []) names.set(tag.id, tag.name);
    }
    for (const role of look.lists.roles) names.set(role.id, role.name);
  }

  const labelOf = new Map(definition.nodes.flatMap((node) => (getStep(node.type)?.fields ?? []).map((field) => [`${node.id} ${field.key}`, field.label])));
  return actions.map((action) => ({
    ...action,
    details: action.details.map((detail) => {
      const picked = picks.filter(({ nodeId, field }) => nodeId === action.nodeId && labelOf.get(`${nodeId} ${field}`) === detail.label);
      const known = picked.flatMap(({ id }) => names.get(id) ?? []);
      return { ...detail, value: known.length > 0 && known.length === picked.length ? known.join(", ") : detail.value };
    }),
  }));
}
