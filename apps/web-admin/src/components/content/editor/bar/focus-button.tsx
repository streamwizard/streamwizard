"use client";

import { Maximize2, Minimize2 } from "lucide-react";
import { IconButton, useIsMac } from "@repo/ui";
import { describeShortcut } from "@/lib/cms/shortcuts";

/** Hides everything around the text, and brings it back. */
export function FocusButton({ focused, onChange }: { focused: boolean; onChange: (focused: boolean) => void }) {
  const mac = useIsMac();
  const Icon = focused ? Minimize2 : Maximize2;
  return (
    <IconButton
      type="button"
      label="Focus mode"
      shortcut={describeShortcut("focus", mac)}
      variant={focused ? "secondary" : "ghost"}
      className="md:size-9"
      aria-pressed={focused}
      // The cursor stays in the text.
      onMouseDown={(event) => event.preventDefault()}
      onClick={() => onChange(!focused)}
    >
      <Icon />
    </IconButton>
  );
}
