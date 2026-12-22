"use client"

import * as React from "react"
import { Toolbar as ToolbarPrimitive } from "radix-ui"

/**
 * A row of controls that is one Tab stop. The left and right arrow, Home and
 * End move between the controls, and Tab comes back to the last one used.
 */
function Toolbar({
  label,
  ...props
}: Omit<React.ComponentProps<typeof ToolbarPrimitive.Root>, "aria-label"> & { label: string }) {
  return <ToolbarPrimitive.Root data-slot="toolbar" aria-label={label} {...props} />
}

/**
 * Goes around each control in a Toolbar: a button, a menu trigger, a link, a
 * select. `disabled` goes here and not on the control, so the arrows skip it.
 */
function ToolbarItem({ disabled, children }: { disabled?: boolean; children: React.ReactElement }) {
  return (
    // Without the type a Radix button gives it: the control can be a link or a select.
    <ToolbarPrimitive.Button asChild type={undefined} disabled={disabled}>
      {children}
    </ToolbarPrimitive.Button>
  )
}

export { Toolbar, ToolbarItem }
