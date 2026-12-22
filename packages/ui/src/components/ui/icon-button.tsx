"use client"

import * as React from "react"

import { cn } from "../../lib/utils"
import { Button } from "./button"
import { Kbd } from "./kbd"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip"

/** Keys whose name for screen readers isn't what we show. */
const KEY_NAMES: Record<string, string> = { Ctrl: "Control", "↑": "ArrowUp", "↓": "ArrowDown" }

const keyShortcuts = (shortcut: string) =>
  shortcut
    .split(" ")
    .map((key) => KEY_NAMES[key] ?? key)
    .join("+")

/**
 * A button that only shows an icon. `label` is its name for screen readers and
 * what the tooltip says, on hover and on keyboard focus. It is required, so a
 * button without a name doesn't compile. 44 px on a phone, 32 px from `md` up.
 */
function IconButton({
  label,
  shortcut,
  className,
  ...props
}: Omit<React.ComponentProps<typeof Button>, "aria-label" | "aria-keyshortcuts" | "title" | "size"> & {
  label: string
  /** Its keys as we show them, with spaces between: "Ctrl K". */
  shortcut?: string
}) {
  return (
    <TooltipProvider delayDuration={400}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            size="icon"
            aria-label={label}
            aria-keyshortcuts={shortcut && keyShortcuts(shortcut)}
            className={cn("size-11 md:size-8", className)}
            {...props}
            // The tooltip only repeats the name and the keys.
            aria-describedby={props["aria-describedby"]}
          />
        </TooltipTrigger>
        <TooltipContent sideOffset={4}>
          {label}{" "}
          {shortcut && <Kbd className="ml-2">{shortcut}</Kbd>}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export { IconButton }
