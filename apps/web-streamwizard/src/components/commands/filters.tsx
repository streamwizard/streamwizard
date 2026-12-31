import { Button, Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@repo/ui";
import { SearchX } from "lucide-react";

// The search and the filters above a list of commands: on the page and in the window with the ready-made ones.

type SearchFieldProps = { label: string; value: string; onChange(value: string): void };

export function SearchField({ label, value, onChange }: SearchFieldProps) {
  return <Input type="search" className="h-11 min-w-32 flex-1 sm:max-w-72 md:h-9" placeholder="Search" aria-label={label} value={value} onChange={({ target }) => onChange(target.value)} />;
}

type FilterSelectProps<Value extends string> = { label: string; options: Record<Value, string>; value: Value; onChange(value: Value): void };

export function FilterSelect<Value extends string>({ label, options, value, onChange }: FilterSelectProps<Value>) {
  return (
    <Select value={value} onValueChange={(next) => onChange(next as Value)}>
      <SelectTrigger className="h-11! md:h-9!" aria-label={label}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {Object.entries<string>(options).map(([option, text]) => (
          <SelectItem key={option} value={option}>
            {text}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

export function NoCommandFound({ onShowAll }: { onShowAll(): void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchX aria-hidden />
        </EmptyMedia>
        <EmptyTitle>No command found</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" className="h-11 md:h-9" onClick={onShowAll}>
          Show all commands
        </Button>
      </EmptyContent>
    </Empty>
  );
}
