import { Progress } from "@repo/ui/components/ui/progress";

// What the page of one OBS node and of one ingest node show the same way.

export function UsageBar({ label, value, pct }: { label: string; value: string; pct: number }) {
  return (
    <div className="space-y-1">
      <div className="flex justify-between gap-3 text-xs text-muted-foreground">
        <span>{label}</span>
        <span className="tabular-nums">{value}</span>
      </div>
      <Progress value={Math.min(100, Math.max(0, pct))} />
    </div>
  );
}

export const share = (used: number, total: number) => (total > 0 ? (used / total) * 100 : 0);

export function Fact({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="font-medium break-words">{children}</dd>
    </div>
  );
}
