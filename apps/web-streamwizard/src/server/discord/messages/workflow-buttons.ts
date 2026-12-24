import "server-only";

import { z } from "zod";
import { listWorkflows } from "@repo/supabase/queries/workflows/manage";
import type { AuthContext } from "@/lib/auth";

const configSchema = z.object({ buttonName: z.string().trim().min(1), serverId: z.string().default("") });

/** The button names the streamer's workflows listen to in this server, for the workflow buttons of a message. */
export async function listWorkflowButtonNames({ supabase, user }: Pick<AuthContext, "supabase" | "user">, guildId: string): Promise<string[]> {
  const workflows = await listWorkflows(supabase, user.id);
  const names = workflows.flatMap(({ triggerType, triggerConfig }) => {
    if (triggerType !== "discord.button_clicked") return [];
    // A workflow somebody is still filling in may have no name yet.
    const { data } = configSchema.safeParse(triggerConfig);
    return data && (data.serverId === "" || data.serverId === guildId) ? [data.buttonName] : [];
  });
  return [...new Set(names)].sort((a, b) => a.localeCompare(b));
}
