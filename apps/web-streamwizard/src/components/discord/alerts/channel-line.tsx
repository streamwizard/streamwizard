import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui";
import type { AlertChannel } from "@/lib/discord/alerts/alert";

/** A channel on Twitch: its picture and name. */
export function ChannelLine({ channel: { name, login, avatarUrl } }: { channel: Pick<AlertChannel, "name" | "login" | "avatarUrl"> }) {
  return (
    <span className="flex min-w-0 items-center gap-3">
      <Avatar className="size-9 shrink-0">
        <AvatarImage src={avatarUrl ?? undefined} alt="" />
        <AvatarFallback>{name.slice(0, 1).toUpperCase()}</AvatarFallback>
      </Avatar>
      <span className="min-w-0 text-left">
        <span className="block truncate text-sm font-medium">{name}</span>
        <span className="text-muted-foreground block truncate text-xs">twitch.tv/{login}</span>
      </span>
    </span>
  );
}
