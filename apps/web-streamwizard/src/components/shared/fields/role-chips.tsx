"use client";

import { Toggle } from "@repo/ui";
import type { AudienceRole } from "@repo/workflows/audience/schema";
import { AUDIENCE_ROLE_LABELS } from "@repo/workflows/audience/schema";
import { Award, Check, Crown, Gem, Heart, type LucideIcon, Palette, PenLine, ShieldCheck, Star, Sword, Users } from "lucide-react";

export const ROLE_ICONS: Record<AudienceRole, LucideIcon> = {
  everyone: Users,
  follower: Heart,
  subscriber: Star,
  vip: Gem,
  moderator: Sword,
  lead_moderator: ShieldCheck,
  editor: PenLine,
  broadcaster: Crown,
  founder: Award,
  artist: Palette,
};

/** The shape of a chip, also for the ones next to these. */
export const CHIP_CLASS = "h-11 rounded-full px-4 md:h-8 md:px-3";

// Picked is filled in, so a chip under the mouse never looks like a picked one.
const TOGGLE_CLASS =
  "text-muted-foreground hover:text-foreground hover:bg-muted/60 data-[state=on]:border-primary data-[state=on]:bg-primary data-[state=on]:text-primary-foreground data-[state=on]:hover:bg-primary/90 data-[state=on]:hover:text-primary-foreground";

type RoleChipsProps<T extends AudienceRole> = {
  /** What is being picked, for a screen reader. */
  label: string;
  roles: readonly T[];
  picked: readonly AudienceRole[];
  onToggle(role: T, on: boolean): void;
};

/** Kinds of people to pick, any number of them. */
export function RoleChips<T extends AudienceRole>({ label, roles, picked, onToggle }: RoleChipsProps<T>) {
  return (
    <div role="group" aria-label={label} className="flex flex-wrap gap-2">
      {roles.map((role) => {
        const on = picked.includes(role);
        // A check in place of the icon, so the chip keeps its width.
        const Icon = on ? Check : ROLE_ICONS[role];
        return (
          <Toggle key={role} variant="outline" pressed={on} onPressedChange={(next) => onToggle(role, next)} className={`${CHIP_CLASS} ${TOGGLE_CLASS}`}>
            <Icon aria-hidden />
            {AUDIENCE_ROLE_LABELS[role]}
          </Toggle>
        );
      })}
    </div>
  );
}
