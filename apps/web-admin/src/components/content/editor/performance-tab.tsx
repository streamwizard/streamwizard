import type { ReactNode } from "react";
import { LocalTime } from "@/components/shared/local-time";
import { finishShare, readingTime, type PostStats } from "@/lib/cms/post-stats";

function Figure({ label, value, note }: { label: string; value: string; note?: string }) {
  return (
    <div>
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="text-xl font-semibold">{value}</dd>
      {note && <dd className="text-xs text-muted-foreground">{note}</dd>}
    </div>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="text-xs text-muted-foreground">{children}</p>;

/** How a post that is or was on the site is read. Null: it wasn't counted yet. */
export function PerformanceTab({ stats }: { stats: PostStats | null }) {
  if (!stats) {
    return (
      <p className="text-muted-foreground">
        No numbers yet. Posts are counted once a day, so a new one has its first numbers tomorrow.
      </p>
    );
  }
  const { views, readers, readSeconds, topLinks, counted } = stats;
  const number = (value: number) => value.toLocaleString("en-US");
  return (
    <>
      {counted.late && (
        <p className="text-amber-600 dark:text-amber-400" role="status">
          The daily count hasn&apos;t worked lately. These are the last numbers we have.
        </p>
      )}
      <dl className="grid grid-cols-2 gap-x-3 gap-y-4">
        <Figure label="Views" value={number(views)} />
        <Figure label="Readers" value={number(readers)} note="One person counts once a day" />
        <Figure label="Got to 75% of the text" value={finishShare(stats) ?? "–"} note="Of the readers" />
        <Figure
          label="Reading time"
          value={readSeconds === null ? "–" : readingTime(readSeconds)}
          note="Half of the readers take longer"
        />
      </dl>
      <div className="space-y-2">
        <p className="font-medium">Most clicked links</p>
        {topLinks.length === 0 ? (
          <p className="text-muted-foreground">Nobody clicked a link in the text.</p>
        ) : (
          <ul className="space-y-1">
            {topLinks.map(({ type, target, clicks }) => (
              <li key={`${type} ${target}`} className="flex items-baseline justify-between gap-3">
                <span className="min-w-0 truncate" title={target}>
                  {target}
                </span>
                <span className="shrink-0 text-muted-foreground tabular-nums">{number(clicks)}</span>
              </li>
            ))}
          </ul>
        )}
      </div>
      <div className="space-y-1.5 border-t pt-3">
        <Note>
          The last 30 days, counted <LocalTime iso={counted.at} format="short" />. Our own visits are in there too.
        </Note>
        <Note>
          Declined cookies? Still counted, without a name or a lasting id. Not counted: visitors who leave the cookie
          question open, and browsers that block tracking.
        </Note>
      </div>
    </>
  );
}
