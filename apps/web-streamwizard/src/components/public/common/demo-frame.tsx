import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/** The box a playable demo sits in, with a line that says what it is. */
export function DemoFrame({ label, action, className, children }: { label: string; action?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <div
      className={cn(
        "overflow-hidden rounded-2xl border border-white/[0.08] bg-white/[0.03] shadow-[0_16px_48px_-16px_rgba(158,122,255,0.25)]",
        className,
      )}
    >
      <div className="flex min-h-11 flex-wrap items-center justify-between gap-2 border-b border-white/[0.08] px-4 py-2">
        <p className="text-xs text-muted-foreground">{label}</p>
        {action}
      </div>
      {children}
    </div>
  );
}

/** A button inside a demo: a choice, or something to press. */
export function DemoButton({
  pressed,
  disabled,
  onClick,
  className,
  children,
}: {
  /** Leave out for a button that does something instead of being picked. */
  pressed?: boolean;
  disabled?: boolean;
  onClick(): void;
  className?: string;
  children: ReactNode;
}) {
  return (
    <button
      type="button"
      aria-pressed={pressed}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        "inline-flex min-h-10 items-center justify-center gap-2 rounded-lg border px-3.5 text-sm font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-purple-300/70 disabled:pointer-events-none disabled:opacity-45",
        pressed
          ? "border-purple-400/50 bg-purple-500/20 text-purple-100"
          : "border-white/[0.1] bg-white/[0.04] text-foreground hover:bg-white/[0.09]",
        className,
      )}
    >
      {children}
    </button>
  );
}
