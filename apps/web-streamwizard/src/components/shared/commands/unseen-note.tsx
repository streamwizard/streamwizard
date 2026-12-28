import { KeyRound } from "lucide-react";
import { roleNames, type UnseenRole } from "@/lib/commands/permissions";

/** Under who can use it: Twitch doesn't tell us yet who these people are. */
export function UnseenNote({ roles }: { roles: readonly UnseenRole[] }) {
  if (roles.length === 0) return null;
  return (
    <p className="flex gap-2 text-sm">
      <KeyRound className="text-muted-foreground mt-0.5 size-4 shrink-0" aria-hidden />
      Twitch needs your OK before we can see who your {roleNames(roles)} are. Save this first, then press Connect Twitch on the page.
    </p>
  );
}
