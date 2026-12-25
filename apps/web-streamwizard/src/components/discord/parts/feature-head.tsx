import "server-only";

import type { DiscordServerState } from "@repo/supabase/queries/discord/servers/servers";
import type { DiscordServerSwitch } from "@repo/supabase/queries/discord/servers/settings";
import { FeatureRow } from "@/components/discord/feature-row";
import { Notice } from "@/components/discord/notice";
import { findFeature } from "@/lib/discord/features";
import { loadServerOverview } from "@/server/discord/servers/overview";

interface FeatureHeadProps {
  access: DiscordServerState;
  feature: DiscordServerSwitch;
  /** Instead of all its problems, when the page shows some of them next to what they are about. */
  problems?: string[];
  /** Below another one on the same page. What is true for the whole server stands at the first. */
  second?: boolean;
  /** The list below has its own "1 of 2", in a <UsageHeading>. */
  counted?: boolean;
}

/** The top of a feature's page: its switch, what it does, and everything that stands in its way. As on the overview. */
export async function FeatureHead({ access, feature: key, problems, second = false, counted = false }: FeatureHeadProps) {
  const feature = findFeature(key);
  if (!feature) throw new Error(`${key} has no line in DISCORD_FEATURES`);
  const { features, permissionsKnown } = await loadServerOverview(access, [feature]);

  return (
    <div className="space-y-3">
      {!permissionsKnown && !second && (
        <Notice>
          <p data-record="true">Discord didn&apos;t tell us what the bot may do in this server. Reload the page in a minute to see if it misses a permission.</p>
        </Notice>
      )}
      {features.map(({ missing, ...row }) => (
        // A new key when it was switched elsewhere: the switch keeps its own state.
        <FeatureRow
          key={String(row.enabled)}
          guildId={access.server.guild_id}
          // On without anything set up: the page itself says that, next to where to do it.
          feature={{ ...row, missing: row.enabled ? null : missing, href: null, usage: counted ? null : row.usage, problems: problems ?? row.problems }}
        />
      ))}
    </div>
  );
}
