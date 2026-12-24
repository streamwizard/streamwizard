"use client";

import { MoreHorizontal } from "lucide-react";
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from "@repo/ui";

/**
 * The "more" menu on a row of a DataList: a labelled button at the foot of the
 * card, an icon in the table. DataList switches on its own width, so this does too.
 */
export function RowMenu({
  label,
  children,
}: {
  /** Names the row for screen readers. */
  label: string;
  /** `DropdownMenuItem`s. */
  children: React.ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          aria-label={`Actions for ${label}`}
          className="h-11 md:h-8 @max-2xl:border @2xl:w-10 @2xl:px-0 md:@2xl:w-8"
        >
          <MoreHorizontal className="size-4" aria-hidden />
          <span className="@2xl:hidden">Actions</span>
        </Button>
      </DropdownMenuTrigger>
      {/* Rows tall enough to hit with a thumb. */}
      <DropdownMenuContent align="end" className="min-w-44 [&_[data-slot=dropdown-menu-item]]:min-h-11 md:[&_[data-slot=dropdown-menu-item]]:min-h-8">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
