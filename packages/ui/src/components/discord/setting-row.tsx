import type { ReactNode } from "react";
import { Label } from "../ui/label";

/** One labelled setting: label and hint on the left, control on the right. Stacks when its own
 * column is narrow (a phone, or a tablet with the sidebar open), not just on a small screen. */
export function SettingRow({
  htmlFor,
  label,
  hint,
  children,
}: {
  htmlFor?: string;
  label: string;
  hint?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="@container py-3 first:pt-0 last:pb-0">
      <div className="grid gap-2 @lg:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @lg:items-center @lg:gap-6">
        <div className="space-y-0.5">
          <Label htmlFor={htmlFor}>{label}</Label>
          {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
        </div>
        <div className="flex min-w-0 @lg:justify-end">{children}</div>
      </div>
    </div>
  );
}
