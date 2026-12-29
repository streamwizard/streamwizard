import type { FeatureRow as Feature } from "@/server/discord/servers/overview";
import { AddBotButton } from "./add-bot-button";
import { Notice } from "./notice";

const listed = new Intl.ListFormat("en-GB");

interface MissingPermissionsProps {
  guildId: string;
  features: Feature[];
  missesAdministrator: boolean;
}

/** What the features that are on can't do now, with one button that adds all of it. When they all work: what an administrator could do more. */
export function MissingPermissions({ guildId, features, missesAdministrator }: MissingPermissionsProps) {
  const stuck = features.filter(({ enabled, missingPermissions }) => enabled && missingPermissions.length > 0);
  const names = [...new Set(stuck.flatMap(({ missingPermissions }) => missingPermissions))];
  if (names.length === 0) {
    if (!missesAdministrator) return null;
    return (
      <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
        <p className="text-muted-foreground text-sm">Is a channel missing from a list? Make the bot an administrator, so it sees your private channels too.</p>
        <AddBotButton guildId={guildId} variant="outline" size="sm" className="h-11 shrink-0 md:h-8">
          Make it administrator
        </AddBotButton>
      </div>
    );
  }
  return (
    <Notice>
      <p>
        The bot misses {names.length === 1 ? "a permission" : "permissions"} in this server: {names.join(", ")}. Until you add{" "}
        {names.length === 1 ? "it" : "them"}, this doesn&apos;t work: {listed.format(stuck.map(({ label }) => label))}.
      </p>
      <AddBotButton guildId={guildId} variant="outline" size="sm" className="h-11 md:h-8">
        {names.length === 1 ? "Add permission" : "Add permissions"}
      </AddBotButton>
    </Notice>
  );
}
