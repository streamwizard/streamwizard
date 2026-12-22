import { cn } from "@/lib/utils";

/** Where in a post a search found it: the guide section, and the text around the match. */
export interface SearchMatchText {
  section: string | null;
  snippet: string | null;
}

export function SearchMatch({ match, className }: { match: SearchMatchText; className?: string }) {
  if (!match.section && !match.snippet) return null;
  return (
    <span className={cn("block text-xs font-normal text-muted-foreground", className)}>
      {match.section && (
        <span className="font-medium">
          In “{match.section}”{match.snippet && ": "}
        </span>
      )}
      {match.snippet}
    </span>
  );
}
