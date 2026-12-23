import { IconButton } from "@repo/ui";
import type { MarkKind } from "@/lib/cms/revisions/live-marks";
import { cn } from "@/lib/utils";

// The signs of the history (revisions/block-list.tsx), so it isn't only the
// colour that says what happened.
const LOOKS: Record<MarkKind, { sign: string; className: string }> = {
  added: { sign: "+", className: "border-added text-added" },
  changed: { sign: "~", className: "border-dashed border-foreground/70 text-foreground" },
  removed: { sign: "−", className: "border-transparent text-destructive" },
};

interface MarkButtonProps extends Omit<React.ComponentProps<typeof IconButton>, "label" | "children"> {
  kind: MarkKind;
  words: string;
}

/** One mark in the margin. It says what differs on hover and on focus, and to a screen reader. */
export function MarkButton({ kind, words, className, ...props }: MarkButtonProps) {
  const { sign, className: look } = LOOKS[kind];
  return (
    <IconButton
      {...props}
      type="button"
      label={words}
      variant="ghost"
      data-live-mark={kind}
      className={cn("absolute h-6 w-6 rounded-sm p-0 md:h-6 md:w-6", className)}
    >
      {/* The button goes over the edge of the text to be easy to hit, what it shows stays inside. */}
      <span aria-hidden className={cn("mr-2 h-full w-4 border-r-2 text-center font-mono text-sm leading-6 font-bold", look)}>
        {sign}
      </span>
    </IconButton>
  );
}
