import type { ReactNode } from "react";
import { CircleCheck, TriangleAlert } from "lucide-react";
import { cn } from "@/lib/utils";

/** A sentence that stays on the page: something is wrong and what to do about it, or something worked. */
export function Notice({ good = false, children }: { good?: boolean; children: ReactNode }) {
  const Icon = good ? CircleCheck : TriangleAlert;
  return (
    <div
      role="status"
      className={cn("flex items-start gap-3 rounded-lg border p-4 text-sm", good ? "border-emerald-500/40 bg-emerald-500/5" : "border-amber-500/40 bg-amber-500/5")}
    >
      <Icon
        aria-hidden
        className={cn("mt-0.5 h-4 w-4 shrink-0", good ? "text-emerald-600 dark:text-emerald-400" : "text-amber-600 dark:text-amber-400")}
      />
      <div className="min-w-0 flex-1 space-y-3">{children}</div>
    </div>
  );
}
