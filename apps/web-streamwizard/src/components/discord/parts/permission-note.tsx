import { AddBotButton } from "@/components/discord/add-bot-button";
import { Notice } from "@/components/discord/notice";
import type { FeatureRow } from "@/server/discord/servers/overview";
import { ProblemList } from "./problem-list";

type PermissionNoteProps = { guildId: string; feature: Pick<FeatureRow, "key" | "enabled" | "missingPermissions"> };

/** What the bot isn't allowed to do for a feature, with the button that adds it. Nothing when it may do everything. */
export function PermissionNote({ guildId, feature: { key, enabled, missingPermissions } }: PermissionNoteProps) {
  if (missingPermissions.length === 0) return null;
  const one = missingPermissions.length === 1;
  return (
    <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
      {enabled ? (
        <ProblemList problems={[`The bot misses ${one ? "a permission" : "permissions"} in this server: ${missingPermissions.join(", ")}.`]} />
      ) : (
        <p className="text-muted-foreground text-sm">The bot still needs this in your server: {missingPermissions.join(", ")}.</p>
      )}
      <AddBotButton guildId={guildId} feature={key === "tickets" ? undefined : key} variant="outline" size="sm" className="h-11 shrink-0 md:h-8">
        {one ? "Add permission" : "Add permissions"}
      </AddBotButton>
    </div>
  );
}

/** Instead of saying that nothing is missing, when nobody knows. */
export function PermissionsUnknown() {
  return (
    <Notice>
      <p data-record="true">Discord didn&apos;t tell us what the bot may do in this server. Reload the page in a minute to see if it misses a permission.</p>
    </Notice>
  );
}
