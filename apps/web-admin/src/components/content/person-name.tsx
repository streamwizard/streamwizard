import { Bot } from "lucide-react";
import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/ui/avatar";
import { cn } from "@/lib/utils";
import type { CmsPerson } from "@/types/cms";

/**
 * An admin's picture and name. Null when the version or comment no longer says
 * who it was. `agent` is set when that admin's AI agent made it.
 */
export function PersonName({
  person,
  agent,
  className,
}: {
  person: CmsPerson | null;
  agent?: string | null;
  className?: string;
}) {
  if (agent) {
    return (
      <span className={cn("inline-flex min-w-0 items-center gap-1.5 align-middle", className)}>
        <Bot aria-hidden className="size-4 shrink-0" />
        <span className="truncate">
          {agent}, {person ? `${person.name}'s agent` : "an AI agent"}
        </span>
      </span>
    );
  }
  if (!person) return <span className={cn("text-muted-foreground", className)}>Unknown</span>;
  return (
    <span className={cn("inline-flex min-w-0 items-center gap-1.5 align-middle", className)}>
      <Avatar size="sm" aria-hidden>
        {person.avatarUrl && <AvatarImage src={person.avatarUrl} alt="" />}
        <AvatarFallback>{person.name.charAt(0).toUpperCase()}</AvatarFallback>
      </Avatar>
      <span className="truncate">{person.name}</span>
    </span>
  );
}
