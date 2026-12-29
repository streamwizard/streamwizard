import { Label, Switch } from "@repo/ui";

type SwitchFieldProps = { id: string; label: string; help: string; checked: boolean; onChange(checked: boolean): void };

/** One thing that is on or off, with a line about what it does. */
export function SwitchField({ id, label, help, checked, onChange }: SwitchFieldProps) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-lg border p-3">
      <div className="space-y-0.5">
        <Label htmlFor={id}>{label}</Label>
        <p id={`${id}-help`} className="text-muted-foreground text-sm">
          {help}
        </p>
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} aria-describedby={`${id}-help`} className="relative after:absolute after:-inset-x-1.5 after:-inset-y-3.5" />
    </div>
  );
}
