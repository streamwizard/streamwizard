import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/ui/avatar";
import { cn } from "@/lib/utils";

/** A server's icon from Discord, or its first letter when it has none or the icon was changed since. */
export function ServerIcon({ guildId, name, iconHash, className }: { guildId: string; name: string; iconHash: string | null; className?: string }) {
  return (
    <Avatar className={cn("size-10 rounded-lg", className)}>
      {iconHash && <AvatarImage src={`https://cdn.discordapp.com/icons/${guildId}/${iconHash}.webp?size=96`} alt="" />}
      <AvatarFallback className="rounded-lg font-medium" aria-hidden>
        {Array.from(name.trim())[0]?.toUpperCase()}
      </AvatarFallback>
    </Avatar>
  );
}
