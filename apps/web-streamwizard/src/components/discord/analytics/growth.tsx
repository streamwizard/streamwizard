"use client";

import Link from "next/link";
import { growthSentence, leftEarlySentence } from "@/lib/discord/analytics/growth";
import { count, type DayPoint, type Totals } from "@/lib/discord/analytics/numbers";
import { discordServerPath } from "@/lib/discord/pages";
import type { TopInvite } from "@/server/discord/analytics/load";
import { JoinsLeaves } from "./joins-leaves";
import { Panel } from "./panel";
import { useLiveToday } from "./today-context";

interface GrowthProps {
  /** How much of the grid it takes. */
  className?: string;
  guildId: string;
  points: DayPoint[];
  now: Totals;
  /** From when it counts, when that is a day in this period. */
  since: string | null;
  /** Null: the invite tracker is off. */
  invites: TopInvite[] | null;
}

/** Who comes and goes. */
export function Growth({ guildId, points, now, since, invites, className }: GrowthProps) {
  const early = leftEarlySentence(now);
  const { members: total } = useLiveToday();
  return (
    <Panel id="growth" title="Who comes and goes" className={className}>
      <div className="space-y-1 text-sm">
        <p>
          {growthSentence(now)}
          {total !== null && ` You have ${count(total)} ${total === 1 ? "member" : "members"} now.`}
        </p>
        {early && <p className="text-muted-foreground">{early}</p>}
        {since && <p className="text-muted-foreground">Counted since {since}. Discord doesn&apos;t tell us who came and went before that.</p>}
      </div>
      <JoinsLeaves points={points} />
      <Invites guildId={guildId} invites={invites} />
    </Panel>
  );
}

function Invites({ guildId, invites }: Pick<GrowthProps, "guildId" | "invites">) {
  const page = (
    <Link href={discordServerPath(guildId, "invites")} className="inline-flex min-h-11 items-center underline underline-offset-4 md:min-h-0" data-record="true">
      {invites ? "See all invite links" : "Turn on the invite tracker"}
    </Link>
  );
  if (!invites) {
    return (
      <div className="mt-auto border-t pt-4 text-sm">
        <p className="text-muted-foreground" data-record="true">
          Want to know which link people come in through?
        </p>
        {page}
      </div>
    );
  }
  return (
    <div className="space-y-2 border-t pt-4 text-sm">
      <h4 className="font-medium" data-record="true">
        Best invite links
      </h4>
      {invites.length === 0 ? (
        <p className="text-muted-foreground" data-record="true">
          Nobody joined through a link we know in this time.
        </p>
      ) : (
        <ol className="space-y-1">
          {invites.map(({ title, joined }) => (
            <li key={title} className="flex justify-between gap-3">
              <span className="min-w-0 truncate">{title}</span>
              <span className="shrink-0 font-medium tabular-nums">{count(joined)} joined</span>
            </li>
          ))}
        </ol>
      )}
      {page}
    </div>
  );
}
