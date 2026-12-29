import { Switch } from "@repo/ui";

/** The switch at the end of a row in a list, with the word next to it where there is room. */
export function OnOffSwitch({ name, on, onToggle }: { name: string; on: boolean; onToggle(next: boolean): void }) {
  return (
    <>
      <span className="text-muted-foreground hidden w-7 text-right text-sm sm:block" aria-hidden>
        {on ? "On" : "Off"}
      </span>
      <Switch checked={on} onCheckedChange={onToggle} aria-label={`${name}, on or off`} className="relative mr-2 after:absolute after:-inset-x-1.5 after:-inset-y-3.5" />
    </>
  );
}
