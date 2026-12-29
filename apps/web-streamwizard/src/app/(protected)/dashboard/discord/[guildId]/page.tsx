import type { Metadata } from "next";
import { Suspense } from "react";
import { AddBotButton } from "@/components/discord/add-bot-button";
import { Analytics, AnalyticsLoading } from "@/components/discord/analytics/analytics";
import { StartAnalytics } from "@/components/discord/analytics/start-analytics";
import { MissingPermissions } from "@/components/discord/missing-permissions";
import { type ModulePart, partOf } from "@/components/discord/module-card";
import { Notice } from "@/components/discord/notice";
import { PermissionsUnknown } from "@/components/discord/parts/permission-note";
import { RemoveServer } from "@/components/discord/remove-server";
import { NeedsAttention, ServerModules } from "@/components/discord/server-modules";
import { analyticsView, type AnalyticsView } from "@/lib/discord/analytics/periods";
import { featuresOn } from "@/lib/discord/features";
import { DISCORD_MODULES, type DiscordModule } from "@/lib/discord/pages";
import { SERVER_STOPS } from "@/lib/discord/stops";
import { hasAnalytics } from "@/server/discord/analytics/load";
import { loadServerOverview } from "@/server/discord/servers/overview";
import { type ActiveServer, getOwnDiscordServer } from "@/server/discord/servers/page";
import { loadRulesPart } from "@/server/discord/welcome/load";

export const metadata: Metadata = { title: "Discord server" };

interface DiscordServerPageProps {
  params: Promise<{ guildId: string }>;
  searchParams: Promise<{ range?: string | string[] }>;
}

export default async function DiscordServerPage({ params, searchParams }: DiscordServerPageProps) {
  const { guildId } = await params;
  const access = await getOwnDiscordServer(guildId);
  const { server } = access;

  return (
    <div className="space-y-8">
      {access.status === "active" ? (
        <ActiveServerPage access={access} view={analyticsView((await searchParams).range)} />
      ) : (
        <>
          <Notice>
            <p data-record="true">{SERVER_STOPS[access.why].text}</p>
            {SERVER_STOPS[access.why].addAgain && (
              <AddBotButton guildId={guildId} size="sm" className="h-11 md:h-8">
                Add the bot again
              </AddBotButton>
            )}
          </Notice>
          {/* The sidebar has no pages for a server that stopped, so the danger zone is here. */}
          <RemoveServer guildId={guildId} name={server.name} botIsIn={!server.removed_at} />
        </>
      )}
    </div>
  );
}

async function ActiveServerPage({ access, view }: { access: ActiveServer; view: AnalyticsView }) {
  const guildId = access.server.guild_id;
  const [{ features, otherProblems, permissionsKnown, missesAdministrator }, rules] = await Promise.all([loadServerOverview(access), loadRulesPart(access.settings)]);
  const partsOf = ({ segment }: DiscordModule): ModulePart[] => {
    const here = featuresOn(segment).map(({ key }) => key);
    const parts = features.filter(({ key }) => here.includes(key)).map(partOf);
    // The rules have no switch: they are in Discord or they aren't. They come between hello and the role.
    return segment === "welcome" ? parts.toSpliced(1, 0, rules) : parts;
  };
  const modules = DISCORD_MODULES.map((module) => ({ module, parts: partsOf(module) }));

  return (
    <>
      {!permissionsKnown && <PermissionsUnknown />}
      {otherProblems.length > 0 && (
        <Notice>
          {otherProblems.map((problem) => (
            <p key={problem}>{problem}</p>
          ))}
        </Notice>
      )}
      <MissingPermissions guildId={guildId} features={features} missesAdministrator={missesAdministrator} />
      {access.settings.analytics_enabled ? (
        <>
          <NeedsAttention guildId={guildId} modules={modules} />
          <Suspense key={view.key} fallback={<AnalyticsLoading />}>
            <Analytics access={access} view={view} />
          </Suspense>
          <ServerModules guildId={guildId} modules={modules} />
        </>
      ) : (
        <>
          <ServerModules guildId={guildId} modules={modules} />
          <StartAnalytics guildId={guildId} wasOn={await hasAnalytics(guildId)} />
        </>
      )}
    </>
  );
}
