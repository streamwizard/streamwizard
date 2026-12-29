import type { AnalyticsStream } from "@repo/supabase/queries/discord/servers/analytics";
import { LIVE_COLOR } from "@/lib/discord/analytics/chart";
import { type LiveComparison, liveSentence } from "@/lib/discord/analytics/numbers";
import { BarLine } from "./bar-list";
import { NoData, RowsShape } from "./no-data";
import { Panel } from "./panel";
import { StreamsWindow } from "./streams-window";

interface LiveOrNotProps {
  /** How much of the grid it takes. */
  className?: string;
  comparison: LiveComparison | null;
  streams: AnalyticsStream[];
  /** When the counting started. Null: that isn't known. */
  sinceAt: string | null;
  timeZone: string;
}

const amount = (value: number): string => (value >= 10 ? Math.round(value).toLocaleString("en-US") : value.toFixed(1).replace(/\.0$/, ""));

function Pair({ label, live, offline }: { label: string; live: number; offline: number }) {
  const most = Math.max(live, offline) || 1;
  return (
    <div className="space-y-2">
      <h4 className="text-sm font-medium" data-record="true">
        {label}
      </h4>
      <ul className="space-y-1.5">
        <BarLine name="Live" value={amount(live)} part={live / most} color={LIVE_COLOR} />
        <BarLine name="Not live" value={amount(offline)} part={offline / most} />
      </ul>
    </div>
  );
}

/** What a stream does to the server. */
export function LiveOrNot({ comparison, streams, sinceAt, timeZone, className }: LiveOrNotProps) {
  return (
    <Panel id="live-or-not" title="When you're live" className={className}>
      {comparison ? (
        <>
          <p className="text-sm">{liveSentence(comparison)}</p>
          <Pair label="Messages per hour" {...comparison.messages} />
          {comparison.talking && <Pair label="People talking at the same time" {...comparison.talking} />}
        </>
      ) : (
        <NoData shape={<RowsShape rows={[90, 35, 70, 25]} />}>After your next stream you see here if your server gets busier when you&apos;re live.</NoData>
      )}
      {streams.length > 0 && <StreamsWindow streams={streams} sinceAt={sinceAt} timeZone={timeZone} />}
    </Panel>
  );
}
