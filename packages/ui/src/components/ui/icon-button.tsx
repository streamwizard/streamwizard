"use client"

import * as React from "react"

import { cn } from "../../lib/utils"
import { Button } from "./button"
import { Kbd } from "./kbd"
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from "./tooltip"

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
  /** Its keys as the tooltip shows them, and by their standard names: "Ctrl K" and "Control+K". */
  shortcut?: { text: string; aria: string }
}) {
  return (
    <TooltipProvider delayDuration={400}>
      <Tooltip>
        <TooltipTrigger asChild>
          <Button
            // Stays a button for the stylesheet: the tooltip would put its own slot name on it.
            data-slot="button"
            size="icon"
            aria-label={label}
            aria-keyshortcuts={shortcut?.aria}
            className={cn("size-11 md:size-8", className)}
            {...props}
            // The tooltip only repeats the name and the keys.
            aria-describedby={props["aria-describedby"]}
          />
        </TooltipTrigger>
        {/* Without the keys in its copy for screen readers: the button says those itself. */}
        <TooltipContent sideOffset={4} aria-label={label}>
          {label}{" "}
          {shortcut && <Kbd className="ml-2">{shortcut.text}</Kbd>}
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  )
}

export { IconButton }
