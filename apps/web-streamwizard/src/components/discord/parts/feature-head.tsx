import "server-only";

import type { DiscordServerState } from "@repo/supabase/queries/discord/servers/servers";
import type { DiscordServerSwitch } from "@repo/supabase/queries/discord/servers/settings";
import { FeatureTop } from "@/components/discord/feature-top";
import { findFeature } from "@/lib/discord/features";
import { loadServerOverview } from "@/server/discord/servers/overview";
import { PermissionsUnknown } from "./permission-note";

interface FeatureHeadProps {
  access: DiscordServerState;
  feature: DiscordServerSwitch;
  /** Instead of all its problems, when the page shows some of them next to what they are about. */
  problems?: string[];
  /** The list below has its own "1 of 2", in a <UsageHeading>. */
  counted?: boolean;
}

/** The top of a feature's page: its switch, what it does, and everything that stands in its way. */
export async function FeatureHead({ access, feature: key, problems, counted = false }: FeatureHeadProps) {
  const feature = findFeature(key);
  if (!feature) throw new Error(`${key} has no line in DISCORD_FEATURES`);
  const { features, permissionsKnown } = await loadServerOverview(access, [feature]);

  return (
    <div className="space-y-3">
      {!permissionsKnown && <PermissionsUnknown />}
      {features.map((row) => (
        // A new key when it was switched elsewhere: the switch keeps its own state.
        <FeatureTop
          key={String(row.enabled)}
          guildId={access.server.guild_id}
          // On without anything set up is a problem. Off, the switch says it when somebody tries.
          feature={{
            ...row,
            usage: counted ? null : row.usage,
            problems: [...(row.enabled && row.missing ? [row.missing] : []), ...(problems ?? row.problems)],
          }}
        />
      ))}
    </div>
  );
}
