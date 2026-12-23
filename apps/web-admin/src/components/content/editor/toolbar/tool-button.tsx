"use client";

import type { LucideIcon } from "lucide-react";
import { IconButton, ToolbarItem, useIsMac } from "@repo/ui";
import { describeShortcut, markdownFor, type ShortcutName } from "@/lib/cms/shortcuts";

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
  const keys = shortcut && describeShortcut(shortcut, mac);
  const markdown = shortcut && markdownFor(shortcut);
  return (
    <ToolbarItem disabled={disabled}>
      <IconButton
        type="button"
        label={label}
        shortcut={keys && { ...keys, text: markdown ? `${keys.text} or ${markdown}` : keys.text }}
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
