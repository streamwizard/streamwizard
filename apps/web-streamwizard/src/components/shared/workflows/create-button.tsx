import { cn, Spinner } from "@repo/ui";
import { StepTile } from "@/components/shared/workflows/step-tile";

type CreateButtonProps = {
  icon: string;
  title: string;
  text: string;
  /** A framed card where picking one is what the page is for, else a quiet row. */
  look: "card" | "row";
  /** This one is being made. */
  busy: boolean;
  disabled: boolean;
  onClick(): void;
};

/** Makes a workflow: from a recipe, or from what starts it. Its words are our own, never the streamer's. */
export function CreateButton({ icon, title, text, look, busy, disabled, onClick }: CreateButtonProps) {
  return (
    <button
      type="button"
      className={cn(
        "focus-visible:ring-ring/50 hover:bg-accent flex h-full w-full items-start gap-3 rounded-xl text-left transition-colors outline-none focus-visible:ring-[3px] disabled:pointer-events-none disabled:opacity-50",
        look === "card" ? "bg-card border p-4" : "p-3",
      )}
      disabled={disabled}
      aria-busy={busy}
      onClick={onClick}
    >
      <StepTile name={icon} />
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium" data-record="true">{title}</span>
        <span className="text-muted-foreground block text-sm" data-record="true">{text}</span>
      </span>
      {busy && <Spinner className="mt-0.5 shrink-0" />}
    </button>
  );
}
