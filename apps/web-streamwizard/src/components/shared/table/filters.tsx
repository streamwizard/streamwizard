import { Button, Empty, EmptyContent, EmptyHeader, EmptyMedia, EmptyTitle, Input, Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@repo/ui";
import { SearchX } from "lucide-react";

// The search and the filters above a table: on a page and in a window with ready-made ones.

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

/** `what`: one of them, like "command". */
export function NothingFound({ what, onShowAll }: { what: string; onShowAll(): void }) {
  return (
    <Empty>
      <EmptyHeader>
        <EmptyMedia variant="icon">
          <SearchX aria-hidden />
        </EmptyMedia>
        <EmptyTitle>No {what} found</EmptyTitle>
      </EmptyHeader>
      <EmptyContent>
        <Button variant="outline" className="h-11 md:h-9" onClick={onShowAll}>
          Show all {what}s
        </Button>
      </EmptyContent>
    </Empty>
  );
}

export const ALL_TYPES = "all";

/** By the words in the Type column, with only those that are in the table. */
export function TypeFilter({ types, value, onChange }: { types: readonly string[]; value: string; onChange(value: string): void }) {
  const options = { [ALL_TYPES]: "All types", ...Object.fromEntries(types.map((type) => [type, type])) };
  return <FilterSelect label="Which type to show" options={options} value={value in options ? value : ALL_TYPES} onChange={onChange} />;
}
