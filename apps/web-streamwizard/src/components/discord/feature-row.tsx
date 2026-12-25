import Link from "next/link";
import { TriangleAlert } from "lucide-react";
import { Badge } from "@repo/ui/components/ui/badge";
import { Card } from "@repo/ui/components/ui/card";
import type { FeatureRow as Feature } from "@/server/discord/servers/overview";
import { AddBotButton } from "./add-bot-button";
import { FeatureSwitch } from "./feature-switch";

/** One feature on the overview: what it does, its switch, and everything that stands in its way. */
export function FeatureRow({ guildId, feature }: { guildId: string; feature: Feature }) {
  const { key, icon: Icon, label, description, href, enabled, missing, usage, problems, missingPermissions } = feature;
  const missingId = missing ? `${key}-missing` : undefined;

  return (
    <Card className="gap-3 p-4">
      <div className="flex items-start gap-4">
        <div className="bg-muted flex h-10 w-10 shrink-0 items-center justify-center rounded-lg">
          <Icon aria-hidden className="h-5 w-5" />
        </div>
        <div className="min-w-0 flex-1">
          <h3 className="font-medium" data-record="true">
            {href ? (
              <Link href={href} className="hover:underline">
                {label}
              </Link>
            ) : (
              label
            )}
          </h3>
          <p className="text-muted-foreground text-sm" data-record="true">
            {description}
          </p>
          {usage && (
            <p className="text-muted-foreground mt-1 text-xs">
              {usage.used} of {usage.allowed} used
            </p>
          )}
        </div>
        {key === "tickets" ? (
          <Badge variant={enabled ? "secondary" : "outline"} data-record="true">
            {enabled ? "On" : "Off"}
          </Badge>
        ) : (
          <FeatureSwitch guildId={guildId} feature={key} label={label} enabled={enabled} missingId={missingId} />
        )}
      </div>

      {missing && (
        <p id={missingId} className="text-muted-foreground text-sm sm:pl-14">
          {missing}{" "}
          {href && (
            <Link href={href} className="text-foreground underline">
              Set it up
            </Link>
          )}
        </p>
      )}

      {missingPermissions.length > 0 && (
        <div className="flex flex-col items-start gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4 sm:pl-14">
          {enabled ? (
            <Warning>
              The bot misses {missingPermissions.length === 1 ? "a permission" : "permissions"} in this server: {missingPermissions.join(", ")}.
            </Warning>
          ) : (
            <p className="text-muted-foreground text-sm">The bot still needs this in your server: {missingPermissions.join(", ")}.</p>
          )}
          <AddBotButton guildId={guildId} feature={key === "tickets" ? undefined : key} variant="outline" size="sm" className="h-11 shrink-0 md:h-8">
            {missingPermissions.length === 1 ? "Add permission" : "Add permissions"}
          </AddBotButton>
        </div>
      )}

      {problems.map((problem) => (
        <div key={problem} className="sm:pl-14">
          <Warning>{problem}</Warning>
        </div>
      ))}
    </Card>
  );
}

function Warning({ children }: { children: React.ReactNode }) {
  return (
    <p className="flex items-start gap-2 text-sm text-amber-700 dark:text-amber-400">
      <TriangleAlert aria-hidden className="mt-0.5 h-4 w-4 shrink-0" />
      <span>{children}</span>
    </p>
  );
}
