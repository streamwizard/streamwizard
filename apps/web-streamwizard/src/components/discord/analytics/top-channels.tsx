"use client";

import { type ReactNode, Suspense, use, useState } from "react";
import type { AnalyticsChannel } from "@repo/supabase/queries/discord/servers/analytics";
import { Button, Dialog, DialogTrigger, Input, Skeleton } from "@repo/ui";
import { type CountableChannels, channelName } from "@/lib/discord/analytics/channels";
import type { Metric } from "@/lib/discord/analytics/numbers";
import type { AnalyticsRange } from "@/lib/discord/analytics/periods";
import { type ShownChannel, withToday } from "@/lib/discord/analytics/today";
import { CountedChannelName } from "./channel-names";
import { ChannelRows, rankChannels, valueOf } from "./channel-rows";
import { ChannelWindow } from "./channel-window";
import { MetricToggle } from "./metric-toggle";
import { NoData, RowsShape } from "./no-data";
import { Panel } from "./panel";
import { useLiveToday } from "./today-context";
import { QuietChannels } from "./quiet-channels";
import { WindowContent } from "./window-content";

const SHOWN = 5;

interface TopChannelsProps {
  /** How much of the grid it takes. */
  className?: string;
  /** What they had on the whole days. Today is added here. */
  channels: AnalyticsChannel[];
  names: Promise<CountableChannels>;
  /** Whether there is a period before to compare with. */
  canCompare: Record<Metric, boolean>;
  /** Whole days: each channel then opens its own numbers, and we say where nothing happened. */
  days?: { guildId: string; range: AnalyticsRange; choices: Record<string, boolean>; /** Old messages are still being read. */ reading: boolean };
}

/** Where it happens: the busiest channels, and all of them in a window. */
export function TopChannels({ channels: whole, names, canCompare: comparable, days, className }: TopChannelsProps) {
  const channels = withToday(whole, useLiveToday().channels);
  const [metric, setMetric] = useState<Metric>("messages");
  const ranked = rankChannels(channels, metric);
  const canCompare = comparable[metric];
  const first = ranked[0];
  const named = (id: string, name: ReactNode) => (days ? <ChannelWindow guildId={days.guildId} range={days.range} channelId={id} name={name} /> : name);

  return (
    <Panel id="top-channels" title="Busiest channels" action={<MetricToggle value={metric} onChange={setMetric} label="Rank the channels by" />} className={className}>
      {first ? (
        <ChannelRows
          channels={ranked.slice(0, SHOWN)}
          metric={metric}
          most={valueOf(first, metric)}
          canCompare={canCompare}
          withPlaces
          nameOf={(id) => named(id, <CountedChannelName id={id} channels={names} />)}
        />
      ) : (
        <NoData shape={<RowsShape />}>{metric === "voice" ? "Nobody talked together in a voice channel in this time." : "Nobody wrote anything in this time."}</NoData>
      )}
      {ranked.length > SHOWN && <AllChannels ranked={ranked} metric={metric} names={names} canCompare={canCompare} named={named} />}
      {days && !days.reading && <QuietChannels channels={channels} names={names} choices={days.choices} />}
    </Panel>
  );
}

interface AllChannelsProps {
  ranked: ShownChannel[];
  metric: Metric;
  names: Promise<CountableChannels>;
  canCompare: boolean;
  named(id: string, name: ReactNode): ReactNode;
}

function AllChannels(props: AllChannelsProps) {
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm" className="h-11 self-start md:h-8">
          Show all {props.ranked.length} channels
        </Button>
      </DialogTrigger>
      <WindowContent title={props.metric === "voice" ? "Time in voice per channel" : "Messages per channel"} description="The busiest one first.">
        <Suspense fallback={<Skeleton className="h-96" />}>
          <SearchableChannels {...props} />
        </Suspense>
      </WindowContent>
    </Dialog>
  );
}

function SearchableChannels({ ranked, metric, names, canCompare, named }: AllChannelsProps) {
  const answer = use(names);
  const [search, setSearch] = useState("");
  const wanted = search.trim().toLowerCase();
  const found = ranked.filter(({ channel_id }) => channelName(answer, channel_id).toLowerCase().includes(wanted));
  const [first] = ranked;

  return (
    <div className="flex min-h-0 flex-col gap-4">
      <Input
        type="search"
        aria-label="Search a channel"
        placeholder="Search a channel"
        className="h-11 shrink-0 md:h-9"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
      />
      <div className="max-h-[60dvh] min-h-40 overflow-y-auto pr-2">
        {first && found.length > 0 ? (
          <ChannelRows channels={found} metric={metric} most={valueOf(first, metric)} canCompare={canCompare} nameOf={(id) => named(id, channelName(answer, id))} />
        ) : (
          <p className="text-muted-foreground text-sm">No channel is called &quot;{search}&quot;.</p>
        )}
      </div>
    </div>
  );
}
