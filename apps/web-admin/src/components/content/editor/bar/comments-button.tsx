import { MessageSquare } from "lucide-react";
import { Badge, Button } from "@repo/ui";

/** Opens the comments. `open`: how many aren't resolved, null until that is known. */
export function CommentsButton({ open, onClick }: { open: number | null; onClick: () => void }) {
  return (
    <Button variant="ghost" className="h-11 md:h-9" onClick={onClick}>
      <MessageSquare aria-hidden />
      Comments
      {open !== null && open > 0 && <Badge variant="secondary">{open}</Badge>}
    </Button>
  );
}
