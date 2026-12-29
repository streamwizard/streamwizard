import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/ui/avatar";
import { serverIconUrl } from "@/lib/discord/server-icon";
import { cn } from "@/lib/utils";

/** A server's icon from Discord, or its first letter when it has none or the icon was changed since. */
export function ServerIcon({ guildId, name, iconHash, className }: { guildId: string; name: string; iconHash: string | null; className?: string }) {
  const url = serverIconUrl(guildId, iconHash);
  return (
    <Avatar className={cn("size-10 rounded-lg", className)}>
      {url && <AvatarImage src={url} alt="" />}
      <AvatarFallback className="rounded-lg font-medium" aria-hidden>
        {Array.from(name.trim())[0]?.toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
