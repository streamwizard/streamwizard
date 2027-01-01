import { type ReactNode, Suspense } from "react";
import { reportError } from "@repo/sentry";
import { Card } from "@repo/ui/components/ui/card";
import { Skeleton } from "@repo/ui/components/ui/skeleton";
import { ServerOptionsProvider } from "@/components/discord/parts/server-options";
import { RangeLinks } from "@/components/discord/parts/range-links";
import type { CountableChannels } from "@/lib/discord/analytics/channels";
import { FULL, GRID, ONE_THIRD, SMALL, TWO_THIRDS } from "@/lib/discord/analytics/grid";
import { type HistoryState, sinceIn } from "@/lib/discord/analytics/history";
import { insightsOf } from "@/lib/discord/analytics/insights";
import { compareLive, gapsNote, totalsOf, usualActive } from "@/lib/discord/analytics/numbers";
import { addDays, ANALYTICS_VIEWS, analyticsRange, type AnalyticsRange, type AnalyticsView, shortDay, TODAY } from "@/lib/discord/analytics/periods";
import { todayPoint } from "@/lib/discord/analytics/today";
import { discordServerPath } from "@/lib/discord/pages";
import { cn } from "@/lib/utils";
import { loadCountableChannels } from "@/server/discord/analytics/channels";
import { type LoadedAnalytics, loadAnalytics, loadCountedChannels, loadHistory, loadToday, type TodayAnalytics } from "@/server/discord/analytics/load";
import type { ActiveServer } from "@/server/discord/servers/page";
import { loadServerOptions } from "@/server/discord/servers/picker-options";
import { Activity } from "./activity";
import { AnalyticsSettings } from "./analytics-settings";
import { BusiestHours } from "./busiest-hours";
import { DownloadNumbers } from "./download-numbers";
import { Growth } from "./growth";
import { HistoryProgress } from "./history-progress";
import { HowTheyTalk } from "./how-they-talk";
import { LiveOrNot } from "./live-or-not";
import { AnalyticsFailed } from "./load-failed";
import { Members, MembersLoading } from "./members";
import { StandsOut } from "./stands-out";
import { StartMembers } from "./start-members";
import { Headline, TodayHeadline, TodayProvider } from "./today-context";
import { TodayView } from "./today-view";
import { TopChannels } from "./top-channels";

interface AnalyticsProps {
  access: ActiveServer;
  view: AnalyticsView;
}

/** How busy the server is. Shown when the counting is on. */
export async function Analytics({ access, view }: AnalyticsProps) {
  const { server, settings } = access;
  const guildId = server.guild_id;
  const timeZone = settings.analytics_time_zone;
  const history = loadHistory(guildId, timeZone);
  const loaded = await Promise.all([
    // For today too: it says if there are whole days to go to.
    history.then((state) =>
      loadAnalytics(guildId, analyticsRange(view.key), { timeZone, withInvites: settings.invites_enabled, channelsRead: state?.done ?? 0 }),
    ),
    loadToday(guildId, timeZone),
    loadCountedChannels(guildId),
    history,
  ]).catch((error: unknown) => {
    reportError(error, "discord.analytics.load", { guildId });
    return null;
  });
  if (!loaded) return <AnalyticsFailed />;
  const [data, today, choices, state] = loaded;
  const shown = shownView(view, data);
  // From when it is known who did something. Later than the first day: nobody knows what part of all messages somebody wrote.
  const days = [...(shown.key === "today" ? [] : data.points), todayPoint(today.row, today.day)];
  const memberDays = days.findIndex((point) => point.active_members !== null);
  const messages = memberDays === 0 && shown.key !== "today" ? data.now.messages + today.now.messages : null;
  const membersSince = memberDays > 0 ? shortDay(days[memberDays]!.day) : null;
  const members = settings.analytics_members_enabled ? (
    <Suspense fallback={<MembersLoading className={TWO_THIRDS} />}>
      <Members access={access} view={shown} messages={messages} total={today.members ?? data.members} since={membersSince} className={TWO_THIRDS} />
    </Suspense>
  ) : (
    <ServerOptionsProvider options={loadServerOptions(server)}>
      <StartMembers guildId={guildId} className={TWO_THIRDS} />
    </ServerOptionsProvider>
  );
  // Not awaited: only the names of the channels wait for Discord.
  return (
    <AnalyticsContent
      guildId={guildId}
      timeZone={timeZone}
      view={view}
      data={data}
      today={today}
      history={state}
      choices={choices}
      channels={loadCountableChannels(server, settings)}
      members={members}
      perMember={settings.analytics_members_enabled}
    />
  );
}

const hasWholeDays = ({ firstDay, period }: LoadedAnalytics): boolean => firstDay !== null && firstDay <= period.to;

/** Without a day before today there is only today, whatever they ask for: a server that was just made, or the bot didn't begin yet. */
const shownView = (view: AnalyticsView, data: LoadedAnalytics): AnalyticsView => (hasWholeDays(data) ? view : TODAY);

interface AnalyticsContentProps {
  guildId: string;
  timeZone: string;
  view: AnalyticsView;
  data: LoadedAnalytics;
  today: TodayAnalytics;
  /** How far the reading of old messages is. Null: the bot didn't begin. */
  history: HistoryState | null;
  choices: Record<string, boolean>;
  channels: Promise<CountableChannels>;
  /** The most active members, or the way to start counting them. */
  members: ReactNode;
  perMember: boolean;
}

export function AnalyticsContent({ guildId, timeZone, view: asked, data, today, history, choices, channels, members, perMember }: AnalyticsContentProps) {
  const view = shownView(asked, data);
  const { firstDay } = data;

  return (
    <TodayProvider guildId={guildId} fromPage={today}>
      <section aria-labelledby="analytics" className="@container min-w-0 space-y-4">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0 flex-1 basis-80 space-y-2">
            <h2 id="analytics" className="text-lg font-semibold" data-record="true">
              How busy your server is
            </h2>
            {firstDay !== null && view.key !== "today" ? (
              <Headline whole={data.now} before={data.before} range={view} notes={notesOf(data, firstDay)} />
            ) : (
              <TodayHeadline />
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {hasWholeDays(data) && <RangeLinks path={discordServerPath(guildId)} ranges={ANALYTICS_VIEWS} current={view} label="How far back" />}
            <DownloadNumbers guildId={guildId} view={view} withInvites={data.invites !== null} />
            <AnalyticsSettings guildId={guildId} timeZone={timeZone} channels={channels} choices={choices} perMember={perMember} />
          </div>
        </div>
        {!history?.finished && <HistoryProgress guildId={guildId} history={history} />}
        <div className={GRID}>
          {firstDay !== null && view.key !== "today" ? (
            <WholeDays guildId={guildId} timeZone={timeZone} range={view} data={data} today={today} history={history} choices={choices} channels={channels} members={members} />
          ) : (
            <TodayView timeZone={timeZone} channels={channels} members={members} />
          )}
        </div>
      </section>
    </TodayProvider>
  );
}

interface WholeDaysProps extends Pick<AnalyticsContentProps, "guildId" | "timeZone" | "data" | "today" | "history" | "choices" | "channels" | "members"> {
  range: AnalyticsRange;
}

/** The days, what stands out, and each part of it. */
function WholeDays({ guildId, timeZone, range, data, today, history, choices, channels, members }: WholeDaysProps) {
  const active = usualActive(data.rows);
  const { from, before: periodBefore } = data.period;
  // Voice and members weren't counted on the days that were read back.
  const since = sinceIn(history, from);
  const countedBefore = sinceIn(history, periodBefore) === null ? data.before : null;
  const reading = !history?.finished;
  // What isn't compared has today in it.
  const rows = today.row ? [...data.rows, today.row] : data.rows;
  const now = totalsOf([data.now, today.now]);
  // Half of the messages would give the wrong answers.
  const insights = reading ? [] : insightsOf(data);
  const comparison = compareLive(rows);
  return (
    <>
      <Activity
        points={data.points}
        whole={data.now}
        before={data.before}
        countedBefore={countedBefore}
        since={since}
        active={active === null ? null : { now: active, before: data.activeBefore }}
        className={insights.length > 0 ? TWO_THIRDS : FULL}
      />
      {insights.length > 0 && <StandsOut insights={insights} channels={channels} className={ONE_THIRD} />}
      <TopChannels
        channels={data.channels}
        names={channels}
        canCompare={{ messages: data.before !== null, voice: countedBefore !== null }}
        days={{ guildId, range, choices, reading }}
        className={SMALL}
      />
      <LiveOrNot comparison={comparison} streams={data.streams} sinceAt={history?.sinceAt ?? null} timeZone={timeZone} className={SMALL} />
      <HowTheyTalk now={now} rows={rows} emoji={data.emoji} className={SMALL} />
      <Growth
        guildId={guildId}
        points={[...data.points, todayPoint(today.row, today.day)]}
        now={now}
        since={since}
        invites={data.invites}
        className={SMALL}
      />
      {members}
      <BusiestHours hours={data.hours} since={since} timeZone={timeZone} className={FULL} />
    </>
  );
}

/** What to know before believing the numbers. */
function notesOf({ before, points, lastDay, period }: LoadedAnalytics, firstDay: string): string[] {
  const stopped = lastDay !== null && lastDay < addDays(period.today, -1);
  return [
    stopped ? `Nothing was counted since ${shortDay(lastDay)}. Is the bot still in your server?` : gapsNote(points, firstDay),
    before === null ? `There is nothing to compare with yet: our numbers start on ${shortDay(firstDay)}.` : null,
  ].filter((note) => note !== null);
}

/** In the shape of what comes. */
export function AnalyticsLoading() {
  return (
    <div role="status" aria-label="Loading the numbers of your server" className="@container space-y-4">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div className="grow space-y-2">
          <Skeleton className="h-7 w-64 max-w-full" />
          <Skeleton className="h-5 w-full max-w-md" />
        </div>
        <Skeleton className="h-9 w-80 max-w-full" />
      </div>
      <div className={GRID}>
        <Card className={cn("gap-5 p-4", FULL)}>
          <Skeleton className="h-20" />
          <Skeleton className="h-56" />
        </Card>
        {[SMALL, SMALL, SMALL, SMALL, TWO_THIRDS].map((width, index) => (
          <Card key={index} className={cn("p-4", width)}>
            <Skeleton className="h-56" />
          </Card>
        ))}
      </div>
    </div>
  );
}
