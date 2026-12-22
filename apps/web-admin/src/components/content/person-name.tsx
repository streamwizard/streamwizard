import { Avatar, AvatarFallback, AvatarImage } from "@repo/ui/components/ui/avatar";
import { cn } from "@/lib/utils";
import type { CmsPerson } from "@/types/cms";

/** An admin's picture and name. Null when the version or comment no longer says who it was. */
export function PersonName({ person, className }: { person: CmsPerson | null; className?: string }) {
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
