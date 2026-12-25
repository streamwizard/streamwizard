import type { Metadata } from "next";
import { AddBotButton } from "@/components/discord/add-bot-button";
import { FeatureRow } from "@/components/discord/feature-row";
import { Notice } from "@/components/discord/notice";
import { RemoveServer } from "@/components/discord/remove-server";
import { SERVER_STOPS } from "@/lib/discord/stops";
import { loadServerOverview } from "@/server/discord/servers/overview";
import { type ActiveServer, getOwnDiscordServer } from "@/server/discord/servers/page";

export const metadata: Metadata = { title: "Discord server" };

export default async function DiscordServerPage({ params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const access = await getOwnDiscordServer(guildId);
  const { server } = access;

  return (
    <div className="space-y-8">
      {access.status === "active" ? (
        <Features access={access} />
      ) : (
        <Notice>
          <p data-record="true">{SERVER_STOPS[access.why].text}</p>
          {SERVER_STOPS[access.why].addAgain && (
            <AddBotButton guildId={guildId} size="sm" className="h-11 md:h-8">
              Add the bot again
            </AddBotButton>
          )}
        </Notice>
      )}
      <RemoveServer guildId={guildId} name={server.name} botIsIn={!server.removed_at} />
    </div>
  );
}

async function Features({ access }: { access: ActiveServer }) {
  const { features, otherProblems, permissionsKnown } = await loadServerOverview(access);
  return (
    <>
      {!permissionsKnown && (
        <Notice>
          <p data-record="true">
            Discord didn&apos;t tell us what the bot may do in this server. If something doesn&apos;t work, reload this page in a
            minute to see if it misses a permission.
          </p>
        </Notice>
      )}
      {otherProblems.length > 0 && (
        <Notice>
          {otherProblems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </Notice>
      )}
      <section className="space-y-3">
        <h2 className="font-medium">What the bot does here</h2>
        {features.map((feature) => (
          <FeatureRow key={feature.key} guildId={access.server.guild_id} feature={feature} />
        ))}
      </section>
    </>
  );
}
