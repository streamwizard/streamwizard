import type { AnalyticsDay, AnalyticsEmoji } from "@repo/supabase/queries/discord/servers/analytics";
import { readEmoji } from "@/lib/discord/analytics/emoji";
import { count, type Totals } from "@/lib/discord/analytics/numbers";
import { longDay } from "@/lib/discord/analytics/periods";
import { BarLine } from "./bar-list";
import { NoData, RowsShape } from "./no-data";
import { Panel } from "./panel";

/** "120 (12%)" */
const partOf = (part: number, whole: number): string => (part > 0 ? `${count(part)} (${Math.max(1, Math.round((part / whole) * 100))}%)` : count(part));

function Emoji({ written }: { written: string }) {
  const emoji = readEmoji(written);
  if (emoji.kind === "text") return <span className="text-lg leading-none">{emoji.text}</span>;
  // eslint-disable-next-line @next/next/no-img-element -- Discord has it in this size already.
  return <img src={emoji.url} alt={emoji.name} title={emoji.name} width={20} height={20} loading="lazy" className="size-5 object-contain" />;
}

/** Whether there is anything to say about it. */
const hasTalk = ({ now, rows, emoji }: Pick<HowTheyTalkProps, "now" | "rows" | "emoji">): boolean =>
  emoji.length > 0 || now.replies + now.files + now.thread_messages > 0 || rows.some((row) => row.voice_peak > 0 || (row.boosts ?? 0) > 0);

interface HowTheyTalkProps {
  /** How much of the grid it takes. */
  className?: string;
  now: Totals;
  rows: AnalyticsDay[];
  emoji: AnalyticsEmoji[];
}

/** What is behind the number of messages: answers, pictures, threads, and what people react with. */
export function HowTheyTalk({ now, rows, emoji, className }: HowTheyTalkProps) {
  const peak = rows.reduce<AnalyticsDay | null>((most, row) => (row.voice_peak > (most?.voice_peak ?? 0) ? row : most), null);
  const boosts = rows.findLast((row) => row.boosts !== null)?.boosts ?? null;
  const kinds = [
    { name: "Answers to somebody", amount: now.replies },
    { name: "With a picture or file", amount: now.files },
    { name: "In threads and posts", amount: now.thread_messages },
  ];
  const facts = [
    { name: "Most people in voice at once", value: peak?.voice_peak ?? 0, more: peak ? longDay(peak.day) : undefined },
    { name: "Server boosts now", value: boosts ?? 0 },
  ].filter(({ value }) => value > 0);

  if (!hasTalk({ now, rows, emoji })) {
    return (
      <Panel id="how-they-talk" title="How people talk" className={className}>
        <NoData shape={<RowsShape rows={[60, 40, 25, 15]} />}>Answers, pictures, threads and reactions show up here.</NoData>
      </Panel>
    );
  }
  return (
    <Panel id="how-they-talk" title="How people talk" className={className}>
      <ul aria-label="Part of all messages" className="space-y-1.5">
        {kinds.map(({ name, amount }) => (
          <BarLine key={name} name={name} value={partOf(amount, now.messages)} part={now.messages > 0 ? Math.min(1, amount / now.messages) : 0} />
        ))}
      </ul>
      {facts.length > 0 && (
        <dl className="divide-y">
          {facts.map(({ name, value, more }) => (
            <div key={name} className="flex items-baseline justify-between gap-3 px-3 py-2">
              <dt>
                <span data-record="true">{name}</span>
                {more && <span className="text-muted-foreground block text-xs">{more}</span>}
              </dt>
              <dd className="shrink-0 font-medium tabular-nums">{count(value)}</dd>
            </div>
          ))}
        </dl>
      )}
      {emoji.length > 0 && (
        <div className="space-y-2">
          <h4 className="font-medium" data-record="true">
            Most used reactions
          </h4>
          <ol className="flex flex-wrap gap-2">
            {emoji.map(({ emoji: written, times }) => (
              <li key={written} className="bg-muted flex h-8 items-center gap-1.5 rounded-full px-3 tabular-nums">
                <Emoji written={written} />
                {count(times)}
              </li>
            ))}
          </ol>
        </div>
      )}
    </Panel>
  );
}
