import { Alert, AlertDescription, AlertTitle } from "@repo/ui";
import { KeyRound } from "lucide-react";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import { shownName } from "@/lib/commands/describe";
import { type Allowed, permissionsFor, roleNames, unseenIn } from "@/lib/commands/permissions";
import type { CommandItem } from "@/server/commands/load";

type PermissionBannerProps = {
  items: readonly Pick<CommandItem, "command">[];
  allowed: Allowed;
  /** The page to come back to from Twitch. */
  next: string;
};

/** For commands that are on or start a workflow, but whose roles Twitch doesn't tell us about yet. */
export function PermissionBanner({ items, allowed, next }: PermissionBannerProps) {
  const waiting = items.filter(({ command }) => (command.enabled || command.startsWorkflow) && unseenIn(command, allowed).length > 0);
  if (waiting.length === 0) return null;
  const roles = [...new Set(waiting.flatMap(({ command }) => unseenIn(command, allowed)))];
  const names = waiting.map(({ command }) => shownName(command));
  return (
    <Alert>
      <KeyRound aria-hidden />
      <AlertTitle>Twitch needs your OK</AlertTitle>
      <AlertDescription className="flex flex-wrap items-center justify-between gap-3">
        <span className="min-w-48 flex-1">
          We can&apos;t see who your {roleNames(roles)} are yet, so {names.slice(0, 3).join(", ")}
          {names.length > 3 && ` and ${names.length - 3} more`} can&apos;t check them. We only read the list.
        </span>
        <TwitchConnectButton feature={permissionsFor(roles)} next={next} className="h-11 shrink-0 md:h-8" />
      </AlertDescription>
    </Alert>
  );
}
