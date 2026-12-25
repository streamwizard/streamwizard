import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { isGuid } from "@repo/schemas/ids";
import { MessageEditor } from "@/components/discord/messages/message-editor";
import { MessageHead } from "@/components/discord/messages/message-head";
import { MessageTimes } from "@/components/discord/messages/message-times";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { getAuthContext } from "@/lib/auth";
import { discordServerPath } from "@/lib/discord/tabs";
import { loadMessagePage } from "@/server/discord/messages/load";
import { listTwitchRoleIds } from "@/server/discord/messages/twitch-roles";
import { listWorkflowButtonNames } from "@/server/discord/messages/workflow-buttons";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";

export const metadata: Metadata = { title: "Discord message" };

export default async function MessagePage({ params }: { params: Promise<{ guildId: string; id: string }> }) {
  const { guildId, id } = await params;
  const access = await requireDiscordServer(guildId);
  if (!isGuid(id)) notFound();
  const [data, twitchRoleIds, workflowButtons] = await Promise.all([
    loadMessagePage(access, id),
    listTwitchRoleIds(access.settings),
    getAuthContext().then((auth) => listWorkflowButtonNames(auth, guildId)),
  ]);
  // Deleted, here a moment ago or in another tab.
  if (!data) redirect(discordServerPath(guildId, "messages"));
  const { summary, saved, posted, times, timesUsage, streamerName } = data;

  return (
    // Not awaited: only the pickers wait for Discord.
    <ServerOptionsProvider options={loadServerOptions(access.server)}>
      <div className="space-y-8">
        <div className="space-y-6">
          <div className="space-y-2">
            <Link href={discordServerPath(guildId, "messages")} className="text-muted-foreground hover:text-foreground inline-flex min-h-11 items-center gap-1.5 text-sm md:min-h-0">
              <ArrowLeft aria-hidden className="h-4 w-4" />
              All messages
            </Link>
            <MessageHead guildId={guildId} message={summary} />
          </div>
          <MessageEditor
            guildId={guildId}
            summary={summary}
            saved={saved}
            posted={posted}
            serverName={access.server.name ?? "Your server"}
            streamerName={streamerName ?? "YourChannel"}
            workflowButtons={workflowButtons}
            twitchRoleIds={twitchRoleIds}
          />
        </div>
        <MessageTimes guildId={guildId} messageId={id} channelId={saved.channelId} times={times} usage={timesUsage} />
      </div>
    </ServerOptionsProvider>
  );
}
