import { DemoFrame } from "@/components/public/common/demo-frame";

/** A few saved quotes, the way the Quotes tab lists them. */

const QUOTES = [
  { number: 12, text: "I'm not lost, I'm exploring", about: "Minecraft, 14 November 2026" },
  { number: 11, text: "That jump was never possible", about: "Elden Ring, 9 November 2026" },
  { number: 10, text: "Last game. For real this time", about: "Rocket League, 2 November 2026" },
] as const;

export function QuoteCard() {
  return (
    <DemoFrame label="Example quotes">
      <ul className="divide-y divide-white/[0.08]">
        {QUOTES.map(({ number, text, about }) => (
          <li key={number} className="flex gap-4 p-5">
            <span className="w-8 shrink-0 text-sm text-muted-foreground tabular-nums">#{number}</span>
            <div>
              <p className="text-lg leading-snug font-medium">&ldquo;{text}&rdquo;</p>
              <p className="mt-1 text-sm text-muted-foreground">{about}</p>
            </div>
          </li>
        ))}
      </ul>
    </DemoFrame>
  );
}
