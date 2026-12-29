import type { ReactNode } from "react";
import type { Change } from "@/lib/discord/analytics/numbers";
import { cn } from "@/lib/utils";
import { ChangeText } from "./change-text";

export interface NumberCard<Metric extends string> {
  label: string;
  value: string;
  /** What the chart shows when it is picked. Without it the card is only a number. */
  metric?: Metric;
  change?: Change | null;
  extra?: string;
}

interface NumberCardsProps<Metric extends string> {
  cards: NumberCard<Metric>[];
  picked: Metric;
  onPick(metric: Metric): void;
}

const SHAPE =
  "flex min-h-11 items-center justify-between gap-x-3 gap-y-0.5 rounded-lg px-3 py-2 text-left @xl:flex-col @xl:items-start @xl:justify-start";

/** The big numbers. Picking one shows it in the chart below. */
export function NumberCards<Metric extends string>({ cards, picked, onPick }: NumberCardsProps<Metric>) {
  return (
    <div role="group" aria-label="What the chart shows" className="grid grid-cols-1 gap-1 @xl:auto-cols-fr @xl:grid-flow-col @xl:grid-cols-none">
      {cards.map(({ metric, label, value, change = null, extra }) => {
        const content: ReactNode = (
          <>
            <span className="text-muted-foreground shrink-0 text-sm" data-record="true">
              {label}
            </span>
            <span className="order-last shrink-0 text-2xl font-semibold @xl:order-none">{value}</span>
            <span className="ml-auto flex min-w-0 flex-wrap justify-end gap-x-3 @xl:ml-0 @xl:justify-start">
              <ChangeText change={change} />
              {extra && <span className="text-muted-foreground text-xs tabular-nums">{extra}</span>}
            </span>
          </>
        );
        if (metric === undefined) {
          return (
            <div key={label} className={SHAPE}>
              {content}
            </div>
          );
        }
        return (
          <button
            key={label}
            type="button"
            aria-pressed={metric === picked}
            onClick={() => onPick(metric)}
            className={cn(
              SHAPE,
              "focus-visible:ring-ring/50 outline-none focus-visible:ring-[3px]",
              metric === picked ? "bg-muted" : "hover:bg-accent/50",
            )}
          >
            {content}
          </button>
        );
      })}
    </div>
  );
}
