import { ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { cn } from "@/lib/utils";

export type Side = "preview" | "settings";

interface SideColumnProps {
  side: Side;
  onSide: (side: Side) => void;
  /** Focus mode: out of sight, at the size it had (use-focus-mode), so all of it is as it was afterwards. */
  hidden: boolean;
  /** Nothing while the preview isn't open. */
  preview: React.ReactNode;
  /** The settings, which hide themselves. */
  children: React.ReactNode;
}

/**
 * The preview and the settings, next to the text or under it, one at a time.
 * An open preview stays where it is behind the settings, at the same size, so
 * it is still on the same page, scrolled to the same spot.
 */
export function SideColumn({ side, onSide, hidden, preview, children }: SideColumnProps) {
  return (
    <div
      data-side-column
      className={cn(
        "flex min-w-0 flex-col gap-3 xl:max-h-[calc(100dvh-5.5rem)]",
        hidden ? "invisible fixed top-0 left-0" : "relative xl:sticky xl:top-[4.5rem] xl:self-start",
      )}
    >
      <ToggleGroup
        type="single"
        variant="outline"
        value={side}
        // Pressing the one that's on would turn both off.
        onValueChange={(next) => next && onSide(next as Side)}
        aria-label="What's next to the text"
        className="w-full"
      >
        <ToggleGroupItem value="settings" className="h-11 flex-1 md:h-9">
          Settings
        </ToggleGroupItem>
        <ToggleGroupItem value="preview" className="h-11 flex-1 md:h-9">
          Preview
        </ToggleGroupItem>
      </ToggleGroup>
      {preview && (
        <div
          className={cn(
            "h-[85dvh] xl:h-[calc(100dvh-8.5rem)] xl:pb-4",
            side === "settings" && "invisible absolute inset-x-0 top-14 md:top-12",
          )}
        >
          {preview}
        </div>
      )}
      {children}
    </div>
  );
}
