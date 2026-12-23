import { cn } from "@/lib/utils";

/**
 * The row above the text: where the post stands, and what can be done with it.
 * In focus mode it takes the place of the admin's header, at the same height,
 * and stays there: saving, what goes wrong with it and publishing never scroll away.
 */
export function EditorBar({ focused, children }: { focused: boolean; children: React.ReactNode }) {
  return (
    <div
      data-focused={focused || undefined}
      className={cn(
        "group/bar flex items-center justify-between gap-3",
        focused
          ? cn(
              "sticky top-0 z-10 -mx-4 -mt-4 h-14 border-b bg-background/95 px-4 backdrop-blur md:-mx-6 md:-mt-6 md:px-6 [&>*]:flex-nowrap",
              // "View on site", next to the publish button: on a phone the bar needs the room for the save status.
              "max-md:[&_a[target]]:hidden",
            )
          : "flex-wrap",
      )}
    >
      {children}
    </div>
  );
}

const SHOWN = {
  never: "group-data-focused/bar:hidden",
  md: "max-md:group-data-focused/bar:hidden",
  xl: "max-xl:group-data-focused/bar:hidden",
};

/** A part of the bar that makes room while someone only writes. `from`: the width where it has a place then too. */
export function BarExtra({ from = "never", children }: { from?: keyof typeof SHOWN; children: React.ReactNode }) {
  return <div className={cn("contents", SHOWN[from])}>{children}</div>;
}
