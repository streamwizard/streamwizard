"use client";

import { useCallback, useState } from "react";
import { Avatar, AvatarFallback, AvatarImage, Button, Dialog, DialogTrigger, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { DISCORD_ACTIVITY_EVENT } from "@repo/schemas/discord-live";
import { readDiscordMembers } from "@/actions/discord/analytics-members";
import { useServerMessages } from "@/hooks/discord/use-discord-changes";
import {
  activeSentence,
  type ListedMember,
  MEMBER_METRICS,
  type MemberMetric,
  type MemberGroups,
  memberGroups,
  memberValueText,
  rankMembers,
  topThreeSentence,
} from "@/lib/discord/analytics/members";
import { count } from "@/lib/discord/analytics/numbers";
import { type AnalyticsView, TODAY } from "@/lib/discord/analytics/periods";
import { cn } from "@/lib/utils";
import type { LoadedMembers } from "@/server/discord/analytics/members";
import { BarLine, FreePlaces } from "./bar-list";
import { MembersSettings } from "./members-settings";
import { NoData, RowsShape } from "./no-data";
import { Panel } from "./panel";
import { WindowContent } from "./window-content";

const SHOWN = 10;

export interface MembersContentProps {
  /** How much of the grid it takes. */
  className?: string;
  guildId: string;
  view: AnalyticsView;
  fromPage: LoadedMembers;
  /** All messages of the period. Null: not every day of it was counted per member, so nobody knows what part somebody wrote. */
  messages: number | null;
  /** How many members the server has. */
  total: number | null;
  leaderboardOn: boolean;
  /** The first day that was counted per member, when that is after the first day shown. */
  since: string | null;
}

/** Today changes while somebody looks at it. The whole days don't. */
function useMembers({ guildId, view, fromPage }: Pick<MembersContentProps, "guildId" | "view" | "fromPage">): LoadedMembers {
  const [live, setLive] = useState<{ over: LoadedMembers; now: LoadedMembers } | null>(null);
  const ask = useCallback(async () => {
    const answer = await readDiscordMembers({ guildId, view: view.key });
    if (answer.success) setLive({ over: fromPage, now: answer.loaded });
  }, [fromPage, guildId, view.key]);
  useServerMessages(DISCORD_ACTIVITY_EVENT, view.key === TODAY.key ? guildId : null, ask);
  return live?.over === fromPage ? live.now : fromPage;
}

/** Who is most active, how many people that are, and the settings of it. */
export function MembersContent({ guildId, view, fromPage, messages, total, leaderboardOn, since, className }: MembersContentProps) {
  const { members, groups } = useMembers({ guildId, view, fromPage });
  const [metric, setMetric] = useState<MemberMetric>("messages");
  const isToday = view.key === TODAY.key;
  const days = "days" in view ? view.days : 1;
  const { active, groups: named } = memberGroups(groups, days);
  const ranked = rankMembers(members, metric);

  return (
    <Panel id="members" title="Most active members" action={<MembersSettings guildId={guildId} leaderboardOn={leaderboardOn} />} className={className}>
      {active === 0 ? (
        <NoData shape={<RowsShape />}>Nobody wrote, reacted or talked {isToday ? "yet today" : "in this time"}.</NoData>
      ) : (
        <>
          <div className="space-y-1 text-sm">
            <p>{activeSentence(active, total)}</p>
            {messages !== null && <p className="text-muted-foreground">{topThreeSentence(members, messages, active)}</p>}
            {since && <p className="text-muted-foreground">Counted per member since {since}, so older messages aren&apos;t in this list.</p>}
          </div>
          {!isToday && <Groups groups={named} />}
          <div className="flex flex-col items-start gap-4">
            <MetricPicker value={metric} onChange={setMetric} metrics={MEMBER_METRICS.filter(({ key }) => !isToday || key !== "active_days")} />
            {ranked.length > 0 ? (
              <MemberRows members={ranked.slice(0, SHOWN)} metric={metric} twoColumns={ranked.length > 3} />
            ) : (
              <NoData className="w-full" shape={<RowsShape />}>
                Nobody did this {isToday ? "yet today" : "in this time"}.
              </NoData>
            )}
            {ranked.length > SHOWN && (
              <Dialog>
                <DialogTrigger asChild>
                  <Button variant="outline" size="sm" className="h-11 md:h-8">
                    Show the first {ranked.length}
                  </Button>
                </DialogTrigger>
                <WindowContent title="Most active members" description={`Ranked by ${MEMBER_METRICS.find(({ key }) => key === metric)?.label.toLowerCase()}.`}>
                  <div className="max-h-[70dvh] overflow-y-auto pr-2">
                    <MemberRows members={ranked} metric={metric} />
                  </div>
                </WindowContent>
              </Dialog>
            )}
          </div>
        </>
      )}
    </Panel>
  );
}

interface MetricPickerProps {
  value: MemberMetric;
  onChange(metric: MemberMetric): void;
  metrics: readonly { key: MemberMetric; label: string }[];
}

const MetricPicker = ({ value, onChange, metrics }: MetricPickerProps) => (
  <ToggleGroup
    type="single"
    variant="outline"
    size="sm"
    spacing={0}
    aria-label="Rank the members by"
    value={value}
    onValueChange={(next) => next && onChange(next as MemberMetric)}
    className="w-full md:w-auto"
  >
    {metrics.map(({ key, label }) => (
      <ToggleGroupItem key={key} value={key} className="h-11 grow px-1 md:h-8 md:grow-0 md:px-2.5">
        {label}
      </ToggleGroupItem>
    ))}
  </ToggleGroup>
);

interface MemberRowsProps {
  members: ListedMember[];
  metric: MemberMetric;
  /** Where there is room. For a few members one is enough, or half of it is empty. */
  twoColumns?: boolean;
}

function MemberRows({ members, metric, twoColumns = false }: MemberRowsProps) {
  const most = members[0]?.[metric] ?? 1;
  return (
    // The margin is taken back at the bottom: a gap would leave the second column lower.
    <ol className={cn("-mb-1.5 w-full *:mb-1.5 *:break-inside-avoid", twoColumns && "@xl:columns-2 @xl:gap-4")}>
      {members.map((member, index) => (
        <BarLine
          key={member.user_id}
          name={
            <span className="flex items-center gap-2">
              <span className="text-muted-foreground w-5 shrink-0 text-right text-xs tabular-nums">{index + 1}</span>
              <Avatar className="size-6 shrink-0">
                <AvatarImage src={member.avatarUrl ?? undefined} alt="" />
                <AvatarFallback className="text-xs">{(member.name ?? "?").slice(0, 1).toUpperCase()}</AvatarFallback>
              </Avatar>
              <span className="truncate">{member.name ?? "A member"}</span>
            </span>
          }
          value={memberValueText(metric, member[metric])}
          part={member[metric] / most}
        />
      ))}
      {!twoColumns && <FreePlaces taken={members.length} />}
    </ol>
  );
}

/** From the ones who come most to the ones who came once, so the strongest step first. */
const GROUP_STEPS = [5, 3, 1];

/** Who keeps coming back, and who came once: everybody who was active, in three parts. */
function Groups({ groups }: Pick<MemberGroups, "groups">) {
  const parts = groups.map((group, index) => ({ ...group, background: `var(--chart-ramp-${GROUP_STEPS[index]})` }));
  return (
    <div className="space-y-3 border-y py-4">
      <div aria-hidden className="flex h-3 gap-0.5 overflow-hidden rounded-full">
        {parts
          .filter(({ members }) => members > 0)
          .map(({ key, members, background }) => (
            <div key={key} className="min-w-1" style={{ flex: `${members} 0 0`, background }} />
          ))}
      </div>
      <ul aria-label="How often people are active" className="grid grid-cols-1 gap-x-8 gap-y-2 text-sm @xl:grid-cols-3">
        {parts.map(({ key, name, when, members, background }) => (
          <li key={key} className="flex items-center gap-2">
            <span aria-hidden className="size-2.5 shrink-0 rounded-sm" style={{ background }} />
            <span className="min-w-0">
              {name} <span className="text-muted-foreground text-xs">{when}</span>
            </span>
            <span className="ml-auto font-medium tabular-nums @xl:ml-0">{count(members)}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
