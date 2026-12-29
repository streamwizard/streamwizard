import type { CountableChannels } from "@/lib/discord/analytics/channels";
import type { Insight } from "@/lib/discord/analytics/insights";
import { CountedChannelName } from "./channel-names";
import { Panel } from "./panel";

/** What somebody would look for in the charts, in sentences. */
export function StandsOut({ insights, channels, className }: { insights: Insight[]; channels: Promise<CountableChannels>; className?: string }) {
  return (
    <Panel id="stands-out" title="What stands out" className={className}>
      <ul className="divide-y text-sm">
        {insights.map(({ key, text, channelId, after }) => (
          <li key={key} className="py-2 [overflow-wrap:anywhere] first:pt-0 last:pb-0">
            {text}
            {channelId && (
              <strong className="font-medium">
                <CountedChannelName id={channelId} channels={channels} />
              </strong>
            )}
            {after}
          </li>
        ))}
      </ul>
    </Panel>
  );
}
