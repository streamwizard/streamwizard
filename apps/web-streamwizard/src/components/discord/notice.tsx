import type { ReactNode } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/** A sentence that stays on the page: something is wrong and what to do about it, or something worked. */
export function Notice({ good = false, children }: { good?: boolean; children: ReactNode }) {
  const Icon = good ? CircleCheck : TriangleAlert;
  return (
    <div
      role="status"
      className={cn("flex items-start gap-3 rounded-lg p-4 text-sm", good ? "bg-emerald-500/10" : "bg-amber-500/10")}
    >
      <Icon
        aria-hidden
        className={cn("mt-0.5 size-4 shrink-0", good ? "text-emerald-700 dark:text-emerald-400" : "text-amber-800 dark:text-amber-400")}
      />
      <div className="min-w-0 flex-1 space-y-3">{children}</div>
    </div>
  );
}
