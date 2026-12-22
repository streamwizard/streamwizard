"use client";

import type { LucideIcon } from "lucide-react";
import { IconButton, ToolbarItem } from "@repo/ui";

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
  /** "Ctrl K" */
  shortcut?: string;
  icon: LucideIcon;
  active?: boolean;
  disabled?: boolean;
  onClick: () => void;
}) {
  return (
    <ToolbarItem disabled={disabled}>
      <IconButton
        type="button"
        label={label}
        shortcut={shortcut}
        variant={active ? "secondary" : "ghost"}
        className="size-9 md:size-8"
        aria-pressed={active}
        onMouseDown={(event) => event.preventDefault()}
        onClick={onClick}
      >
        <Icon />
      </IconButton>
    </ToolbarItem>
  );
}
