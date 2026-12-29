"use client";

import { cn, Input, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { BUTTON_COLORS, type ButtonLook, ButtonLookSchema, DEFAULT_BUTTON_LOOK, searchButtonIcons } from "@repo/workflows/catalog/button";
import { useMemo, useState } from "react";
import { BUTTON_ICON_COMPONENTS } from "./button-icons";

type ButtonLookFieldProps = {
  id: string;
  value: unknown;
  onChange(value: ButtonLook): void;
};

/** The picture and color of a button in the phone app, picked by looking at them. */
export function ButtonLookField({ id, value, onChange }: ButtonLookFieldProps) {
  const look = ButtonLookSchema.safeParse(value ?? {}).data ?? DEFAULT_BUTTON_LOOK;
  const [query, setQuery] = useState("");
  const groups = useMemo(() => searchButtonIcons(query), [query]);
  const background = BUTTON_COLORS.find((color) => color.value === look.color)?.hex;

  return (
    <div className="space-y-3">
      <Input id={id} type="search" value={query} placeholder="Search a picture" aria-label="Search a picture" onChange={(e) => setQuery(e.target.value)} />
      <ToggleGroup
        type="single"
        spacing={1}
        value={look.icon}
        // Empty when the picked one is pressed again: a button always has a picture.
        onValueChange={(icon) => icon && onChange({ ...look, icon: icon as ButtonLook["icon"] })}
        className="block max-h-72 w-full space-y-3 overflow-y-auto rounded-md border p-2"
        aria-label="Picture"
      >
        {groups.map((group) => (
          <div key={group.label}>
            <p className="text-muted-foreground pb-1 text-xs">{group.label}</p>
            <div className="grid grid-cols-6 gap-1">
              {group.icons.map(({ value: name, label }) => {
                const Icon = BUTTON_ICON_COMPONENTS[name];
                return (
                  <ToggleGroupItem
                    key={name}
                    value={name}
                    aria-label={label}
                    title={label}
                    className="h-10 w-full rounded-md p-0"
                    style={name === look.icon ? { backgroundColor: background, color: "#fff" } : undefined}
                  >
                    <Icon className="h-5 w-5" aria-hidden />
                  </ToggleGroupItem>
                );
              })}
            </div>
          </div>
        ))}
        {groups.length === 0 && <p className="text-muted-foreground p-2 text-sm">Nothing found. Try another word.</p>}
      </ToggleGroup>
      <ToggleGroup
        type="single"
        spacing={1}
        value={look.color}
        onValueChange={(color) => color && onChange({ ...look, color: color as ButtonLook["color"] })}
        className="flex w-full flex-wrap justify-start gap-2"
        aria-label="Color"
      >
        {BUTTON_COLORS.map((color) => (
          <ToggleGroupItem
            key={color.value}
            value={color.value}
            aria-label={color.label}
            title={color.label}
            className={cn("h-8 w-8 min-w-8 rounded-full p-0", color.value === look.color && "ring-foreground ring-2 ring-offset-2")}
            style={{ backgroundColor: color.hex }}
          />
        ))}
      </ToggleGroup>
    </div>
  );
}
