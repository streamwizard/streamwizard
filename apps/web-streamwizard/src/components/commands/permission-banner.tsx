import { Alert, AlertDescription, AlertTitle } from "@repo/ui";
import { KeyRound } from "lucide-react";
import { TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import { type Allowed, permissionsFor, roleNames, unseenIn } from "@/lib/commands/permissions";
import type { CommandItem } from "@/server/commands/load";

/** For commands that are on, but whose roles Twitch doesn't tell us about yet. */
export function PermissionBanner({ items, allowed }: { items: readonly CommandItem[]; allowed: Allowed }) {
  const waiting = items.filter(({ command }) => command.enabled && unseenIn(command, allowed).length > 0);
  if (waiting.length === 0) return null;
  const roles = [...new Set(waiting.flatMap(({ command }) => unseenIn(command, allowed)))];
  const names = waiting.map(({ command }) => `!${command.names[0]}`);
  return (
    <Alert>
      <KeyRound aria-hidden />
      <AlertTitle>Twitch needs your OK</AlertTitle>
      <AlertDescription className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <span>
          We can&apos;t see who your {roleNames(roles)} are yet, so {names.slice(0, 3).join(", ")}
          {names.length > 3 && ` and ${names.length - 3} more`} can&apos;t check them. We only read the list.
        </span>
        <TwitchConnectButton feature={permissionsFor(roles)} next="/dashboard/commands" className="h-11 shrink-0 md:h-8" />
      </AlertDescription>
    </Alert>
  );
}
