import type { FeatureRow as Feature } from "@/server/discord/servers/overview";
import { FeatureSwitch } from "./feature-switch";
import { PermissionNote } from "./parts/permission-note";
import { ProblemList } from "./parts/problem-list";

/** The heading of a feature on its own page: what it does, its switch, and everything that stands in its way. */
export function FeatureTop({ guildId, feature }: { guildId: string; feature: Feature }) {
  const { key, label, description, enabled, missing, usage, problems } = feature;

  return (
    <div className="space-y-3">
      <div className="flex items-start justify-between gap-4">
        <div className="min-w-0 space-y-1">
          <h2 className="text-lg font-semibold" data-record="true">
            {label}
          </h2>
          <p className="text-muted-foreground text-sm" data-record="true">
            {description}
          </p>
        </div>
        {/* Tickets have their own switch, on their own page. */}
        {key !== "tickets" && <FeatureSwitch guildId={guildId} feature={key} label={label} enabled={enabled} missing={missing} />}
      </div>
      {usage && (
        <p className="text-muted-foreground text-sm tabular-nums">
          {usage.used} of {usage.allowed} used
        </p>
      )}
      <PermissionNote guildId={guildId} feature={feature} />
      <ProblemList problems={problems} />
    </div>
  );
}
