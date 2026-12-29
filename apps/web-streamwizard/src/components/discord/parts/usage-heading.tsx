import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";

interface UsageHeadingProps {
  children: string;
  usage: LimitUsage;
  /** Shown once the plan allows no more: what to do about it. */
  full: string;
  /** One of more lists on a page, under the bigger heading. */
  small?: boolean;
}

export const isFull = ({ used, allowed }: LimitUsage): boolean => used >= allowed;

/** The heading of a list that the plan limits, with "2 of 5" beside it. */
export function UsageHeading({ children, usage, full, small = false }: UsageHeadingProps) {
  return (
    <div className="space-y-1">
      <div className="flex items-baseline justify-between gap-4">
        {small ? <h3 className="text-sm font-medium">{children}</h3> : <h2 className="text-lg font-semibold">{children}</h2>}
        <span className="text-muted-foreground shrink-0 text-sm tabular-nums">
          {usage.used} of {usage.allowed} used
        </span>
      </div>
      {isFull(usage) && (
        <p className="text-muted-foreground text-sm" data-record="true">
          {full}
        </p>
      )}
    </div>
  );
}
