import type { Metadata } from "next";
import { AddBotButton } from "@/components/discord/add-bot-button";
import { MissingPermissions } from "@/components/discord/missing-permissions";
import { ModuleCard, type ModulePart, partOf } from "@/components/discord/module-card";
import { Notice } from "@/components/discord/notice";
import { PermissionsUnknown } from "@/components/discord/parts/permission-note";
import { RemoveServer } from "@/components/discord/remove-server";
import { featuresOn } from "@/lib/discord/features";
import { DISCORD_MODULES, type DiscordModule } from "@/lib/discord/pages";
import { SERVER_STOPS } from "@/lib/discord/stops";
import { loadServerOverview } from "@/server/discord/servers/overview";
import { type ActiveServer, getOwnDiscordServer } from "@/server/discord/servers/page";
import { loadRulesPart } from "@/server/discord/welcome/load";

export const metadata: Metadata = { title: "Discord server" };

export default async function DiscordServerPage({ params }: { params: Promise<{ guildId: string }> }) {
  const { guildId } = await params;
  const access = await getOwnDiscordServer(guildId);
  const { server } = access;

  return (
    <div className="space-y-8">
      {access.status === "active" ? (
        <Modules access={access} />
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

async function Modules({ access }: { access: ActiveServer }) {
  const guildId = access.server.guild_id;
  const [{ features, otherProblems, permissionsKnown, missesAdministrator }, rules] = await Promise.all([loadServerOverview(access), loadRulesPart(access.settings)]);
  const partsOf = ({ segment }: DiscordModule): ModulePart[] => {
    const here = featuresOn(segment).map(({ key }) => key);
    const parts = features.filter(({ key }) => here.includes(key)).map(partOf);
    // The rules have no switch: they are in Discord or they aren't. They come between hello and the role.
    return segment === "welcome" ? parts.toSpliced(1, 0, rules) : parts;
  };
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
      {/* By the width of this column, not of the screen: the sidebar takes its part of that. */}
      <div className="@container">
        <div className="grid grid-cols-1 items-start gap-4 @3xl:grid-cols-2">
          {DISCORD_MODULES.map((module) => (
            <ModuleCard key={module.segment} guildId={guildId} module={module} parts={partsOf(module)} />
          ))}
        </div>
      </div>
    </>
  );
}
