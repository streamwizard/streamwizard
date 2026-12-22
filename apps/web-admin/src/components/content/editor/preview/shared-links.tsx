"use client";

import { Trash2 } from "lucide-react";
import { Button } from "@repo/ui";
import { LocalTime } from "@/components/shared/local-time";
import type { CmsPreviewLink } from "@/types/cms";

interface SharedLinksProps {
  links: CmsPreviewLink[];
  pending: boolean;
  onTurnOff: (id: string) => void;
  onTurnOffAll: () => void;
}

/** The links someone outside the editor can still open: what each is for, who made it and whether it gets used. */
export function SharedLinks({ links, pending, onTurnOff, onTurnOffAll }: SharedLinksProps) {
  return (
    <div className="space-y-2">
      <div className="flex min-h-9 items-center justify-between gap-2">
        <p className="text-sm font-medium">Links that still work</p>
        {links.length > 1 && (
          <Button variant="ghost" size="sm" className="h-11 md:h-8" onClick={onTurnOffAll} disabled={pending}>
            Turn off all
          </Button>
        )}
      </div>
      {links.length === 0 ? (
        <p className="text-sm text-muted-foreground">None.</p>
      ) : (
        <ul className="max-h-64 divide-y overflow-y-auto rounded-md border text-sm">
          {links.map((link) => (
            <li key={link.id} className="flex items-center gap-2 px-3 py-2">
              <div className="min-w-0 flex-1">
                <p className="font-medium break-words">{link.label ?? "Shared link"}</p>
                <p className="text-xs text-muted-foreground">
                  {link.madeBy && <>Made by {link.madeBy} · </>}
                  Until <LocalTime iso={link.expiresAt} format="short" /> ·{" "}
                  {link.lastOpenedAt ? (
                    <>
                      Last opened <LocalTime iso={link.lastOpenedAt} format="short" />
                    </>
                  ) : (
                    "Not opened yet"
                  )}
                </p>
              </div>
              <Button
                variant="ghost"
                size="icon"
                className="size-11 shrink-0 md:size-9"
                onClick={() => onTurnOff(link.id)}
                disabled={pending}
                aria-label={link.label ? `Turn off the link "${link.label}"` : "Turn this link off"}
              >
                <Trash2 />
              </Button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
