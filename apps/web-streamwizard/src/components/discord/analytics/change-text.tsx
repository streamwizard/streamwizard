import { Minus, TrendingDown, TrendingUp } from "lucide-react";
import type { Change } from "@/lib/discord/analytics/numbers";

const ICONS = { up: TrendingUp, down: TrendingDown, same: Minus };

/** More or less than the period before. In no color: a quiet week isn't an error. */
export function ChangeText({ change }: { change: Change | null }) {
  if (!change) return null;
  const Icon = ICONS[change.direction];
  return (
    <span className="text-muted-foreground inline-flex items-center gap-1 text-xs">
      <Icon aria-hidden className="size-3.5 shrink-0" />
      {change.text}
    </span>
  );
}
