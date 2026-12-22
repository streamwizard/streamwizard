"use client";

import { DropdownMenuShortcut, useIsMac } from "@repo/ui";
import { describeShortcut, type ShortcutName } from "@/lib/cms/shortcuts";

/** The keys of a menu item, at its end. Not on a phone, which has none. */
export function MenuShortcut({ name }: { name: ShortcutName }) {
  const { text, spoken } = describeShortcut(name, useIsMac());
  return (
    <DropdownMenuShortcut className="max-md:hidden">
      <span aria-hidden>{text}</span>
      <span className="sr-only">{spoken}</span>
    </DropdownMenuShortcut>
  );
}
