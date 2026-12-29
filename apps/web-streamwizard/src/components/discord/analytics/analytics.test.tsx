import { describe, expect, test } from "bun:test";
import { renderToReadableStream } from "react-dom/server";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import type { AnalyticsDay } from "@repo/supabase/queries/discord/servers/analytics";
import type { HistoryState } from "@/lib/discord/analytics/history";
import type { ListedMember } from "@/lib/discord/analytics/members";
import { dayPoints, hourPoints, totalsOf } from "@/lib/discord/analytics/numbers";
import { type AnalyticsView, analyticsRange, periodOf, TODAY } from "@/lib/discord/analytics/periods";
import type { LoadedAnalytics, TodayAnalytics } from "@/server/discord/analytics/load";
import { AnalyticsContent } from "./analytics";
import { ChannelDays } from "./channel-window";
import { DayChart } from "./day-chart";
import { MembersContent, type MembersContentProps } from "./members-content";
import { StartAnalytics } from "./start-analytics";
import { StartMembers } from "./start-members";

const range = analyticsRange("7d");
const period = periodOf(range, "UTC", new Date("2027-03-08T12:00:00Z"));
const row = (day: string, messages: number): AnalyticsDay => ({
  day,
  messages,
  reactions: 0,
  voice_seconds: 0,
  joins: 1,
  leaves: 0,
  members: 10,
  counted_seconds: 86_400,
  read_seconds: 0,
  live_seconds: 0,
  live_read_seconds: 0,
  live_messages: 0,
  live_voice_seconds: 0,
  left_early: 0,
  replies: 0,
  files: 5,
  thread_messages: 0,
  voice_peak: 0,
  boosts: 2,
  active_members: null,
});
const rows = [row("2027-03-06", 20), row("2027-03-07", 30)];
const data: LoadedAnalytics = {
  period,
  firstDay: "2027-03-06",
  lastDay: period.today,
  rows,
  points: dayPoints(rows, period),
  now: totalsOf(rows),
  before: null,
  activeBefore: null,
  members: 10,
  channels: [{ channel_id: "1", messages: 50, reactions: 0, voice_seconds: 0, messages_before: 0, voice_seconds_before: 0 }],
  hours: [{ weekday: 7, hour: 20, messages: 30, voice_seconds: 0, counted_seconds: 3600, read_seconds: 0 }],
  streams: [],
  emoji: [{ emoji: "👍", times: 12 }, { emoji: "<:hype:77>", times: 3 }],
  invites: [{ title: "My Twitch page", joined: 2 }],
};

const today: TodayAnalytics = {
  day: period.today,
  row: null,
  now: { ...totalsOf([]), messages: 4, voice_seconds: 3600, reactions: 8, joins: 1 },
  members: 11,
  active: null,
  hours: hourPoints([{ hour: 9, messages: 4, voice_seconds: 3600 }]),
  channels: data.channels,
};

const done: HistoryState = { since: "2027-02-01", sinceAt: "2027-02-01T12:00:00Z", done: 4, total: 4, finished: true };

async function read(node: React.ReactNode): Promise<string> {
  const stream = await renderToReadableStream(<AppRouterContext value={{ refresh: () => {} } as never}>{node}</AppRouterContext>);
  await stream.allReady;
  return (await new Response(stream).text()).replaceAll("<!-- -->", "").replaceAll("&#x27;", "'");
}
const show = (changes: Partial<LoadedAnalytics> = {}, view: AnalyticsView = range, history: HistoryState | null = done, now: TodayAnalytics = today) =>
  read(
    <AnalyticsContent
      guildId="1"
      timeZone="UTC"
      view={view}
      today={now}
      data={{ ...data, ...changes }}
      history={history}
      choices={{}}
      perMember={false}
      members={<p>members here</p>}
      channels={Promise.resolve({ status: "ready", channels: [{ id: "1", name: "#general", group: "", isPrivate: false }, { id: "2", name: "#art", group: "", isPrivate: false }, { id: "3", name: "#staff", group: "", isPrivate: true }] })}
    />,
  );

test("answers in words, and says from when it counts", async () => {
  const html = await show();
  for (const text of ["People sent 54 messages in the last 7 days.", "our numbers start on 6 Mar", "#general", "Sunday 20:00 to 21:00", "Today so far: 4 messages, 1 h in voice and 1 new member."]) {
    expect(html).toContain(text);
  }
});

test("every graph is there without numbers too, and says there is no data yet", async () => {
  const silent = rows.map((day) => ({ ...day, messages: 0, voice_seconds: 0, reactions: 0, joins: 0, leaves: 0, replies: 0, files: 0, thread_messages: 0, voice_peak: 0, boosts: 0 }));
  const nothing = { ...today, now: totalsOf([]), hours: hourPoints([]), channels: [] };
  const html = await show({ rows: silent, points: dayPoints(silent, period), now: totalsOf(silent), channels: [], hours: [], emoji: [] }, range, done, nothing);
  for (const text of ["Busiest channels", "When you're live", "How people talk", "Who comes and goes", "Busiest hours", "You have 11 members now."]) expect(html).toContain(text);
  // The days, the channels, live or not, how they talk, who comes and goes, and the hours.
  expect(html.split("No data yet").length - 1).toBe(6);
  expect((await show({}, TODAY, done, nothing)).split("No data yet").length - 1).toBe(2);
});

test("a day nobody counted isn't a quiet day", async () => {
  const points = dayPoints([], { from: "2027-03-01", to: "2027-03-03" }).map((point, index) => ({ ...point, messages: 10, live: index === 2, readBack: index < 2, counted: "all" as const }));
  const messages = await read(<DayChart points={points} metric="messages" />);
  expect(messages).toContain("You were live");
  expect(messages).not.toContain("No data yet");
  const voice = await read(<DayChart points={points} metric="voice_seconds" />);
  for (const text of ["No data yet", "Nobody talked together in a voice channel in this time. We count this since 3 Mar."]) expect(voice).toContain(text);
  expect(await read(<DayChart points={points.map((point) => ({ ...point, voice_seconds: point.readBack ? 0 : 60 }))} metric="voice_seconds" />)).toContain("Not counted</li>");
});

test("says what stands out, who came, and how people talk", async () => {
  const html = await show();
  for (const text of ["Your server grew by 3 members: 3 joined and 0 left.", "My Twitch page", "2 joined", "10 (19%)", "Server boosts now", "https://cdn.discordapp.com/emojis/77.webp?size=48", "Nothing happened in #art.", "members here"]) {
    expect(html).toContain(text);
  }
  expect(html).not.toContain("#staff");
  expect(html).not.toContain("Active per day");
  expect(await show({ rows: rows.map((day) => ({ ...day, active_members: 6 })), invites: null })).toContain("Turn on the invite tracker");
});

describe("the most active members", () => {
  const member = (user_id: string, name: string | null, messages: number): ListedMember => ({ user_id, name, avatarUrl: null, messages, reactions: 0, voice_seconds: 0, active_days: 1 });
  const loaded = { members: [member("1", "Mia", 40), member("2", null, 60)], groups: [{ active_days: 1, members: 1 }, { active_days: 5, members: 1 }] };
  const content = (changes: Partial<MembersContentProps> = {}) => read(<MembersContent guildId="1" view={range} fromPage={loaded} messages={100} total={10} leaderboardOn={false} since={null} {...changes} />);

  test("the first one first, and one without a name when the bot is away", async () => {
    const html = await content();
    expect(html).toContain("2 members wrote, reacted or talked, out of 10. That is 1 in 5.");
    expect(html.indexOf("A member")).toBeLessThan(html.indexOf("Mia"));
    expect(html).toContain("3 days or more");
  });

  test("says from when it counts, and today has no days to count", async () => {
    expect(await content({ fromPage: { members: [], groups: [] } })).toContain("Nobody wrote, reacted or talked in this time.");
    expect(await content({ since: "7 Mar" })).toContain("Counted per member since 7 Mar");
    expect(await content({ view: TODAY })).not.toContain("Active days");
  });

  test("before it is on, it says that the members are told", async () => {
    expect(await read(<StartMembers guildId="1" />)).toContain("Your members are told first, and each of them can say no.");
  });
});

test("a channel opens with what happened most there", async () => {
  const html = await read(<ChannelDays points={[{ day: "2027-03-06", messages: 0, voice_seconds: 600 }, { day: "2027-03-07", messages: 0, voice_seconds: 7200 }]} />);
  expect(html).toContain("2 h 10 min in voice in total. The busiest day was Sunday 7 March, with 2 h.");
});

test("today goes hour by hour, and the whole days are one click away", async () => {
  const html = await show({}, TODAY);
  for (const text of ["Today so far: 4 messages", "11 in total", "This changes by itself", "#general", "?range=7d"]) expect(html).toContain(text);
  expect(html).not.toContain("Busiest hours");
});

describe("the days from before the counting", () => {
  const readBack = (changes: Partial<HistoryState> = {}): HistoryState => ({ ...done, since: "2027-03-07", sinceAt: "2027-03-07T12:00:00Z", ...changes });

  test("the page is full while they are read, and doesn't draw conclusions yet", async () => {
    const html = await show({}, range, readBack({ done: 3, total: 12, finished: false }));
    for (const text of ["reading your last 30 days", "3 of 12 channels done.", "People sent 54 messages"]) expect(html).toContain(text);
    for (const text of ["What stands out", "Nothing happened in"]) expect(html).not.toContain(text);
  });

  test("never shows a zero for what nobody counted", async () => {
    const stream = { stream_id: "s", title: "Old", started_at: "2027-03-02T19:00:00Z", ended_at: "2027-03-02T21:00:00Z", messages: 5, voice_seconds: 0, joins: 0 };
    const html = await show({ rows: [{ ...rows[0]!, counted_seconds: 0, read_seconds: 86_400 }, rows[1]!], points: dayPoints([{ ...rows[0]!, counted_seconds: 0, read_seconds: 86_400 }], period), streams: [stream] }, range, readBack());
    for (const text of ["since 7 Mar", "Counted since 7 Mar.", "Not counted", "Show your streams"]) expect(html).toContain(text);
    expect(html).not.toContain("reading your last 30 days");
  });

  test("a server without a day before today shows today, also before the bot begins", async () => {
    const html = await show({ firstDay: null, rows: [], points: dayPoints([], period) }, range, null);
    for (const text of ["This starts in a moment.", "Today so far: 4 messages"]) expect(html).toContain(text);
    for (const text of ["?range=7d", "tomorrow"]) expect(html).not.toContain(text);
  });
});

test("says it when the counting stopped by itself", async () => {
  expect(await show({ lastDay: "2027-03-05" })).toContain("Nothing was counted since 5 Mar.");
});

test("before it is on, it says what is saved", async () => {
  expect(await read(<StartAnalytics guildId="1" wasOn={false} />)).toContain("We don't save who wrote or talked");
  expect(await read(<StartAnalytics guildId="1" wasOn={false} />)).toContain("we read the messages of your last 30 days once");
  expect(await read(<StartAnalytics guildId="1" wasOn />)).toContain("comes back when you start again");
});
