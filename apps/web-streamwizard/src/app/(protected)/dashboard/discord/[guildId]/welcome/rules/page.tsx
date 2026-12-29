import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { StatusBadge } from "@/components/discord/messages/status-badge";
import { PartPage } from "@/components/discord/parts/part-page";
import { RulesForm } from "@/components/discord/welcome/rules-form";
import { getAuthContext } from "@/lib/auth";
import { serverIconUrl } from "@/lib/discord/server-icon";
import { pictureUploadsEnabled } from "@/server/discord/messages/pictures";
import { listTwitchRoleIds } from "@/server/discord/messages/twitch-roles";
import { listWorkflowButtonNames } from "@/server/discord/messages/workflow-buttons";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadRulesPage } from "@/server/discord/welcome/load";

export const metadata: Metadata = { title: "Discord rules" };

export default async function RulesPage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const guildId = server.guild_id;
  const [{ summary, streamerName, ...form }, twitchRoleIds, workflowButtons] = await Promise.all([
    loadRulesPage(access),
    listTwitchRoleIds(settings),
    getAuthContext().then((auth) => listWorkflowButtonNames(auth, guildId)),
  ]);

  return (
    <PartPage access={access} wide>
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h2 className="text-lg font-semibold" data-record="true">
            Rules
          </h2>
          <p className="text-muted-foreground text-sm" data-record="true">
            Posts your rules in the channel you pick. New members can agree to them to get a role.
          </p>
        </div>
        {summary && <StatusBadge status={summary.status} />}
      </div>
      <Card className="p-4">
        <RulesForm
          {...form}
          guildId={guildId}
          summary={summary}
          serverName={server.name}
          serverIcon={serverIconUrl(guildId, server.icon_hash)}
          streamerName={streamerName ?? "YourChannel"}
          workflowButtons={workflowButtons}
          twitchRoleIds={twitchRoleIds}
          uploads={pictureUploadsEnabled()}
        />
      </Card>
    </PartPage>
  );
}
