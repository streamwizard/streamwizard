import { MessageSquareText, Workflow } from "lucide-react";
import type { CommandType } from "@/lib/commands/describe";

const ICONS = { Message: MessageSquareText, Workflow } as const;

export function TypeLabel({ type }: { type: CommandType }) {
  const Icon = ICONS[type];
  return (
    <span className="flex items-center gap-1.5">
      <Icon className="size-4 shrink-0" aria-hidden />
      {type}
    </span>
  );
}
