import type { Metadata } from "next";
import { Card } from "@repo/ui/components/ui/card";
import { FeatureHead } from "@/components/discord/parts/feature-head";
import { PartPage } from "@/components/discord/parts/part-page";
import { JoinRoleForm } from "@/components/discord/welcome/join-role-form";
import { messageStatus } from "@/lib/discord/messages/design";
import { waitsForRules } from "@/lib/discord/welcome/join-role";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { getRules } from "@/server/discord/welcome/rules";

export const metadata: Metadata = { title: "Discord role for new members" };

export default async function JoinRolePage({ params }: { params: Promise<{ guildId: string }> }) {
  const access = await requireDiscordServer((await params).guildId);
  const { server, settings } = access;
  const rules = await getRules(settings);

  return (
    <PartPage access={access}>
      <FeatureHead access={access} feature="join_role" />
      <Card className="p-4">
        <JoinRoleForm
          guildId={server.guild_id}
          saved={{ roleId: settings.join_role_id, afterRules: waitsForRules(settings), buttonText: settings.rules_button_text ?? "" }}
          enabled={settings.join_role_enabled}
          rulesPosted={rules !== null && messageStatus(rules) === "posted"}
        />
      </Card>
    </PartPage>
  );
}
