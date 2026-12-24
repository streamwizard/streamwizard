"use client";

import { useMemo } from "react";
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
import { groupOptions, type OptionGroup, withMissing } from "./picker-list";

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
          ? (group: OptionGroup) => (
              <ComboboxGroup key={group.value} items={group.items}>
                <ComboboxLabel>{group.value}</ComboboxLabel>
                <ComboboxCollection>{(option: PickerOption) => <OptionItem key={option.value} option={option} />}</ComboboxCollection>
              </ComboboxGroup>
            )
          : (option: PickerOption) => <OptionItem key={option.value} option={option} />}
      </ComboboxList>
    </>
  );
}

interface SharedProps {
  id?: string;
  options: PickerOption[];
  placeholder?: string;
  emptyText?: string;
  /** What a saved id that isn't in `options` is called. */
  missingText?: string;
  disabled?: boolean;
}

interface PickerProps extends SharedProps {
  value: string | null;
  onChange: (value: string | null) => void;
}

/**
 * Picks one Discord channel or role. Clearing the input sets `null`, so
 * nullable settings can be unset. A saved id that isn't in the list shows as
 * "Unknown (id)" rather than silently disappearing.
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
  const items = useMemo(() => withMissing(options, value ? [value] : [], missingText), [options, value, missingText]);
  const grouped = useMemo(() => groupOptions(items), [items]);
  const selected = value ? (items.find((o) => o.value === value) ?? null) : null;

  return (
    <Combobox<PickerOption>
      items={grouped}
      value={selected}
      onValueChange={(option) => onChange(option?.value ?? null)}
      isItemEqualToValue={isSameOption}
      disabled={disabled}
    >
      <ComboboxInput id={id} placeholder={placeholder} showClear={!!selected} disabled={disabled} className="w-full" />
      <ComboboxContent>
        <OptionList grouped={grouped !== items} emptyText={emptyText} />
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
  const items = useMemo(() => withMissing(options, value, missingText), [options, value, missingText]);
  const grouped = useMemo(() => groupOptions(items), [items]);
  const selected = useMemo(
    () => value.map((v) => items.find((o) => o.value === v)).filter((o): o is PickerOption => !!o),
    [items, value],
  );

  return (
    <Combobox<PickerOption, true>
      multiple
      items={grouped}
      value={selected}
      onValueChange={(options) => onChange(options.map((o) => o.value))}
      isItemEqualToValue={isSameOption}
      disabled={disabled}
    >
      <ComboboxChips ref={anchor}>
        <ComboboxValue>
          {(chips: PickerOption[]) => (
            <>
              {chips.map((option) => (
                <ComboboxChip key={option.value}>
                  <OptionLabel option={option} />
                </ComboboxChip>
              ))}
              <ComboboxChipsInput id={id} placeholder={chips.length ? undefined : placeholder} disabled={disabled} />
            </>
          )}
        </ComboboxValue>
      </ComboboxChips>
      <ComboboxContent anchor={anchor}>
        <OptionList grouped={grouped !== items} emptyText={emptyText} />
      </ComboboxContent>
    </Combobox>
  );
}
