import { Badge } from "@repo/ui";
import type { MessageStatus } from "@/lib/discord/messages/design";

const LABELS: Record<MessageStatus, string> = {
  draft: "Draft",
  partly: "Partly posted",
  posted: "Posted",
  changed: "Changed since posted",
};

export function StatusBadge({ status }: { status: MessageStatus }) {
  return (
    <Badge variant={status === "posted" ? "secondary" : "outline"} data-record="true">
      {LABELS[status]}
    </Badge>
  );
}
