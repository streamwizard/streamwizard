import { LocalTime } from "@/components/shared/local-time";
import type { TimeFormat } from "@/lib/local-time";

/** LocalTime for epoch ms. They can come from a phone, whose clock can say anything. */
export function Moment({ ms, format = "short", className }: { ms: number; format?: TimeFormat; className?: string }) {
  const date = new Date(ms);
  if (Number.isNaN(date.getTime())) return <span className={className}>Unknown time</span>;
  return <LocalTime iso={date.toISOString()} format={format} className={className} />;
}
