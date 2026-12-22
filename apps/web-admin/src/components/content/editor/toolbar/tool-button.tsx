"use client";

import type { LucideIcon } from "lucide-react";
import { IconButton, ToolbarItem, useIsMac } from "@repo/ui";
import { describeShortcut, type ShortcutName } from "@/lib/cms/shortcuts";

/** An icon in a Toolbar that does something to the text. It leaves focus there. */
export function ToolButton({
  label,
  shortcut,
  icon: Icon,
  active,
  disabled,
  onClick,
}: {
  label: string;
  shortcut?: ShortcutName;
  icon: LucideIcon;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  const mac = useIsMac();
  return (
    <ToolbarItem disabled={disabled}>
      <IconButton
        type="button"
        label={label}
        shortcut={shortcut && describeShortcut(shortcut, mac)}
        variant={active ? "secondary" : "ghost"}
        aria-pressed={active}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
      >
        <Icon />
      </IconButton>
    </ToolbarItem>
  );
}
