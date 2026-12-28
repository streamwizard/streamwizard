"use client";

import {
  Button,
  cn,
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@repo/ui";
import { Check, ChevronsUpDown, Plus } from "lucide-react";
import { useState } from "react";

/**
 * One list look for the workflow builder and the commands: the "@" value popup
 * and every dropdown draw their options with OptionItems, and the dropdowns open
 * them with OptionPicker. Both are the shadcn Popover and Command.
 */

export type PickerOption = {
  value: string;
  label: string;
  /** Shown faint on the right: where a value comes from, a scene name. */
  detail?: string;
  /** Options with the same group share a heading. */
  group?: string;
  /** A dot in front of the label: a Discord role's colour. */
  color?: string;
  /** Why it can't be picked. It's still listed, greyed out. */
  disabledReason?: string;
};

/**
 * The list popups (dropdowns and the "@" list): as wide as their longest
 * label up to 24rem, so nothing is cut off. They're portaled, so they may
 * reach past the side panel; collision handling keeps them on screen.
 */
export const POPUP_CLASS = "w-max min-w-64 max-w-[min(24rem,calc(100vw-1rem))] p-0";

/** More options than this get a search box. */
const SEARCH_FROM = 7;

function ColorDot({ color }: { color?: string }) {
  if (!color) return null;
  return <span className="size-2.5 shrink-0 rounded-full" style={{ backgroundColor: color }} aria-hidden />;
}

function byGroup(options: readonly PickerOption[]): [string | undefined, PickerOption[]][] {
  const groups = new Map<string | undefined, PickerOption[]>();
  for (const option of options) groups.set(option.group, [...(groups.get(option.group) ?? []), option]);
  return [...groups.entries()];
}

/**
 * The options as Command items. `itemValue` is what Command tracks for the
 * highlight: the option's value by default; the dropdown passes a unique key
 * because a value can be "" ("Any reward").
 */
export function OptionItems({
  options,
  selected,
  onSelect,
  itemValue = (option) => option.value,
}: {
  options: readonly PickerOption[];
  selected?: string;
  onSelect(value: string): void;
  itemValue?(option: PickerOption, index: number): string;
}) {
  let index = 0;
  return byGroup(options).map(([group, items]) => (
    <CommandGroup key={group ?? ""} heading={group}>
      {items.map((option) => {
        const key = itemValue(option, index++);
        return (
          <CommandItem
            key={key}
            value={key}
            keywords={[option.label, option.detail ?? ""]}
            disabled={option.disabledReason !== undefined}
            // Only the name is dimmed: the reason has to stay readable.
            className="data-[disabled=true]:opacity-100"
            onSelect={() => onSelect(option.value)}
          >
            <Check className={cn("h-4 w-4 shrink-0", option.value === selected ? "opacity-100" : "opacity-0")} />
            <span className="grid min-w-0 gap-0.5">
              <span className={cn("flex min-w-0 items-center gap-2", option.disabledReason !== undefined && "opacity-50")}>
                <ColorDot color={option.color} />
                <span className="min-w-0 break-words">{option.label}</span>
              </span>
              {option.disabledReason !== undefined && <span className="text-muted-foreground text-xs">{option.disabledReason}</span>}
            </span>
            {option.detail && <span className="text-muted-foreground ml-auto shrink-0 pl-3 text-xs">{option.detail}</span>}
          </CommandItem>
        );
      })}
    </CommandGroup>
  ));
}

type OptionPickerProps = {
  id?: string;
  value: string | undefined;
  options: readonly PickerOption[];
  onChange(value: string): void;
  /** Shown when the value matches no option. */
  placeholder?: string;
  /** Its name for a screen reader, when no label belongs to it. */
  label?: string;
  className?: string;
  /** An item under the options that does something instead of picking ("New reward"). */
  action?: { label: string; onSelect(): void };
};

/** A dropdown in the same look as the "@" list: a button like an input that opens a searchable list. */
export function OptionPicker({ id, value, options, onChange, placeholder = "Pick one", label, className, action }: OptionPickerProps) {
  const [open, setOpen] = useState(false);
  const current = options.find((option) => option.value === value);
  const searchable = options.length >= SEARCH_FROM;

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger asChild>
        <Button
          id={id}
          type="button"
          variant="outline"
          role="combobox"
          aria-expanded={open}
          aria-label={label && `${label}: ${current?.label ?? placeholder}`}
          className={cn("w-full min-w-0 justify-between font-normal", className)}
        >
          <span className={cn("flex min-w-0 items-center gap-2", !current && "text-muted-foreground")}>
            <ColorDot color={current?.color} />
            <span className="truncate">{current?.label ?? placeholder}</span>
          </span>
          <ChevronsUpDown className="text-muted-foreground h-4 w-4 shrink-0" />
        </Button>
      </PopoverTrigger>
      <PopoverContent className={cn(POPUP_CLASS, "min-w-(--radix-popover-trigger-width)")} align="start" collisionPadding={8}>
        {/* Without a search box the list itself takes focus, so the arrow keys work straight away. */}
        <Command tabIndex={searchable ? undefined : 0} className="outline-none">
          {searchable && <CommandInput placeholder="Search" />}
          <CommandList>
            <CommandEmpty>Nothing matches that.</CommandEmpty>
            <OptionItems
              options={options}
              selected={current?.value}
              itemValue={(option, index) => `${index} ${option.label} ${option.detail ?? ""}`}
              onSelect={(next) => {
                onChange(next);
                setOpen(false);
              }}
            />
            {action && (
              <>
                {options.length > 0 && <CommandSeparator />}
                <CommandGroup forceMount>
                  <CommandItem
                    forceMount
                    value={`action ${action.label}`}
                    onSelect={() => {
                      setOpen(false);
                      action.onSelect();
                    }}
                  >
                    <Plus className="h-4 w-4 shrink-0" />
                    <span>{action.label}</span>
                  </CommandItem>
                </CommandGroup>
              </>
            )}
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  );
}
