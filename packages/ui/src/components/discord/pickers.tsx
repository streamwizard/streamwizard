"use client";

import { type ComponentProps, useMemo, useState } from "react";
import {
  Combobox,
  ComboboxChip,
  ComboboxChips,
  ComboboxChipsInput,
  ComboboxCollection,
  ComboboxContent,
  ComboboxEmpty,
  ComboboxGroup,
  ComboboxInput,
  ComboboxItem,
  ComboboxLabel,
  ComboboxList,
  ComboboxValue,
  useComboboxAnchor,
} from "../ui/combobox";
import type { PickerOption } from "./options";
import { groupOptions, type OptionGroup, orderForSearch, withMissing } from "./picker-list";

const isSameOption = (a: PickerOption, b: PickerOption) => a.value === b.value;

function OptionLabel({ option }: { option: PickerOption }) {
  return (
    <span className="flex min-w-0 items-center gap-2">
      {option.color && (
        <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: option.color }} aria-hidden />
      )}
      <span className="truncate">{option.label}</span>
    </span>
  );
}

function OptionItem({ option }: { option: PickerOption }) {
  if (option.disabledReason === undefined) {
    return (
      <ComboboxItem value={option}>
        <OptionLabel option={option} />
      </ComboboxItem>
    );
  }
  // Only the name is dimmed: the reason has to stay readable.
  return (
    <ComboboxItem value={option} disabled className="data-[disabled]:opacity-100">
      <span className="grid min-w-0 gap-0.5">
        <span className="opacity-50">
          <OptionLabel option={option} />
        </span>
        <span className="text-xs text-muted-foreground">{option.disabledReason}</span>
      </span>
    </ComboboxItem>
  );
}

function OptionList({ grouped, emptyText }: { grouped: boolean; emptyText: string }) {
  return (
    <>
      <ComboboxEmpty>{emptyText}</ComboboxEmpty>
      <ComboboxList>
        {grouped
          ? (group: OptionGroup, position: number) => (
              // New in another place: Base UI doesn't see a group that moves, and Enter would pick what stood first before.
              <ComboboxGroup key={`${position} ${group.value}`} items={group.items}>
                <ComboboxLabel>{group.value}</ComboboxLabel>
                <ComboboxCollection>{(option: PickerOption) => <OptionItem key={option.value} option={option} />}</ComboboxCollection>
              </ComboboxGroup>
            )
          : (option: PickerOption) => <OptionItem key={option.value} option={option} />}
      </ComboboxList>
    </>
  );
}

/** The list a picker shows, saved ids included, and what makes Enter pick the first match while somebody types. */
function useOptionList(options: PickerOption[], saved: string[], missingText: string | undefined) {
  const [query, setQuery] = useState("");
  const all = useMemo(() => withMissing(options, saved, missingText), [options, saved, missingText]);
  const listed = useMemo(() => orderForSearch(all, query), [all, query]);
  const items = useMemo(() => groupOptions(listed), [listed]);
  return {
    all,
    grouped: items !== listed,
    root: {
      items,
      autoHighlight: true,
      isItemEqualToValue: isSameOption,
      onInputValueChange: (text: string, { reason }: { reason: string }) => reason === "input-change" && setQuery(text),
      // Not sooner: the list would jump while it closes.
      onOpenChangeComplete: (open: boolean) => open || setQuery(""),
    },
  };
}

type PickerKeyDown = NonNullable<ComponentProps<typeof ComboboxInput>["onKeyDown"]>;

/** Two keys that would do something nobody asked for. */
const onPickerKeyDown: PickerKeyDown = (event) => {
  const input = event.currentTarget;
  const isOpen = input.getAttribute("aria-expanded") === "true";
  // On a closed list Escape would empty the picker. Now it's for what is around it, like a dialog.
  if (event.key === "Escape" && !isOpen) event.preventBaseUIHandler();
  // Nothing has that name, and the list says so. It would close, or send the form it is in.
  if (event.key === "Enter" && isOpen && input.hasAttribute("data-list-empty")) {
    event.preventDefault();
    event.preventBaseUIHandler();
  }
};

interface SharedProps {
  id?: string;
  options: PickerOption[];
  placeholder?: string;
  emptyText?: string;
  /** What a saved id that isn't in `options` is called, like "Deleted role". Left out it's "Unknown" and the id. */
  missingText?: string;
  disabled?: boolean;
}

interface PickerProps extends SharedProps {
  value: string | null;
  onChange: (value: string | null) => void;
}

const NOTHING_SAVED: string[] = [];

/**
 * Picks one Discord channel or role. Emptying the input or the X sets `null`,
 * so nullable settings can be unset. A saved id that isn't in the list stays
 * visible rather than silently disappearing.
 */
export function Picker({
  id,
  options,
  value,
  onChange,
  placeholder,
  emptyText = "Nothing found",
  missingText,
  disabled,
}: PickerProps) {
  const saved = useMemo(() => (value ? [value] : NOTHING_SAVED), [value]);
  const { all, grouped, root } = useOptionList(options, saved, missingText);
  // A new name while the list is open waits until it closes: Base UI takes a changed field for a search.
  const [held, setHeld] = useState<{ value: string; name: string } | null>(null);
  const newest = value ? all.find((o) => o.value === value)?.label : undefined;
  const name = held && held.value === value ? held.name : newest;
  const [refills, setRefills] = useState(0);
  // Base UI writes the name in the field again for every new object, so there is one only when that's wanted:
  // not when the page draws again while somebody types.
  const selected = useMemo(() => (value && name !== undefined ? { value, label: name, refills } : null), [value, name, refills]);

  return (
    <Combobox<PickerOption>
      {...root}
      value={selected}
      onValueChange={(option) => onChange(option?.value ?? null)}
      onOpenChange={(open) => setHeld(open && value && newest !== undefined ? { value, name: newest } : null)}
      disabled={disabled}
    >
      <ComboboxInput
        id={id}
        placeholder={placeholder}
        showClear={!!selected}
        disabled={disabled}
        className="w-full"
        onKeyDown={onPickerKeyDown}
        // Emptied, but the caller keeps a value: there is always a time zone. An empty field would say there is none.
        onBlur={(event) => selected && event.currentTarget.value === "" && setRefills((count) => count + 1)}
      />
      <ComboboxContent>
        <OptionList grouped={grouped} emptyText={emptyText} />
      </ComboboxContent>
    </Combobox>
  );
}

interface MultiPickerProps extends SharedProps {
  value: string[];
  onChange: (value: string[]) => void;
}

/** The same for a list of channels or roles, each with its own chip. */
export function MultiPicker({
  id,
  options,
  value,
  onChange,
  placeholder,
  emptyText = "Nothing found",
  missingText,
  disabled,
}: MultiPickerProps) {
  const anchor = useComboboxAnchor();
  const { all, grouped, root } = useOptionList(options, value, missingText);
  const selected = useMemo(
    () => value.map((v) => all.find((o) => o.value === v)).filter((o): o is PickerOption => !!o),
    [all, value],
  );

  return (
    <Combobox<PickerOption, true>
      multiple
      {...root}
      value={selected}
      onValueChange={(options) => onChange(options.map((o) => o.value))}
      disabled={disabled}
    >
      <ComboboxChips ref={anchor}>
        <ComboboxValue>
          {(chips: PickerOption[]) => (
            <>
              {chips.map((option) => (
                <ComboboxChip key={option.value} removeLabel={`Take off ${option.label}`}>
                  <OptionLabel option={option} />
                </ComboboxChip>
              ))}
              <ComboboxChipsInput
                id={id}
                placeholder={chips.length ? undefined : placeholder}
                disabled={disabled}
                onKeyDown={onPickerKeyDown}
              />
            </>
          )}
        </ComboboxValue>
      </ComboboxChips>
      <ComboboxContent anchor={anchor}>
        <OptionList grouped={grouped} emptyText={emptyText} />
      </ComboboxContent>
    </Combobox>
  );
}
