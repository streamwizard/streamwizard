import type { Metadata } from "next";
import { FeatureTop } from "@/components/discord/feature-top";
import { InviteResults } from "@/components/discord/invites/invite-results";
import { NewInviteDialog } from "@/components/discord/invites/new-invite-dialog";
import { StartCounting } from "@/components/discord/invites/start-counting";
import { Notice } from "@/components/discord/notice";
import { RangeLinks } from "@/components/discord/parts/range-links";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { DISCORD_FEATURES } from "@/lib/discord/features";
import { hasInvites } from "@/lib/discord/invites/overview";
import { INVITE_RANGES, inviteRange } from "@/lib/discord/invites/ranges";
import { discordServerPath } from "@/lib/discord/pages";
import { loadInvites } from "@/server/discord/invites/load";
import { loadServerOverview } from "@/server/discord/servers/overview";
import { requireDiscordServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";

export const metadata: Metadata = { title: "Discord invites" };

/** Instead of the bot's own report, which can be a few minutes late. */
const WITHOUT_PERMISSION = "Without it the bot can't see which link people use, so everybody who joins now is counted as link unknown.";

interface InvitesPageProps {
  params: Promise<{ guildId: string }>;
  searchParams: Promise<{ range?: string | string[] }>;
}

export default async function InvitesPage({ params, searchParams }: InvitesPageProps) {
  const access = await requireDiscordServer((await params).guildId);
  const guildId = access.server.guild_id;
  const range = inviteRange((await searchParams).range);

  const { features, permissionsKnown } = await loadServerOverview(
    access,
    DISCORD_FEATURES.filter(({ key }) => key === "invites"),
  );
  const missesPermission = features.some(({ missingPermissions }) => missingPermissions.length > 0);
  const invites = await loadInvites(guildId, range, { mayList: permissionsKnown && !missesPermission });
  const isOn = access.settings.invites_enabled;

  return (
    // Not awaited: only the channel names wait for Discord.
    <ServerOptionsProvider options={loadServerOptions(access.server)}>
      <div className="space-y-8">
        {isOn ? (
          <div className="space-y-3">
            {features.map((feature) => (
              <FeatureTop
                key={feature.key}
                guildId={guildId}
                feature={{ ...feature, problems: missesPermission ? [WITHOUT_PERMISSION] : feature.problems }}
              />
            ))}
            {!permissionsKnown && (
              <Notice>
                <p data-record="true">
                  Discord didn&apos;t tell us what the bot may do in this server, so we can&apos;t say if it can see
                  your links right now. Reload the page in a minute.
                </p>
              </Notice>
            )}
          </div>
        ) : (
          <StartCounting guildId={guildId} asksPermission={missesPermission} />
        )}

        {(isOn || hasInvites(invites)) && (
          <section aria-labelledby="invite-links" className="space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 id="invite-links" className="text-lg font-semibold" data-record="true">
                Your invite links
              </h2>
              {isOn && <NewInviteDialog guildId={guildId} />}
            </div>
            <RangeLinks path={discordServerPath(guildId, "invites")} ranges={INVITE_RANGES} current={range} label="Joined in" />
            <InviteResults guildId={guildId} invites={invites} range={range} isOn={isOn} />
          </section>
        )}
      </div>
    </ServerOptionsProvider>
  );
}
