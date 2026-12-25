"use client";

import { useId } from "react";
import { ChevronDown } from "lucide-react";
import { Card, Collapsible, CollapsibleContent, CollapsibleTrigger } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { saveDiscordTwitchRoles } from "@/actions/discord/roles";
import { PickerNote } from "@/components/discord/parts/list-picker";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { RolePicker } from "@/components/discord/parts/role-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import type { RolesPage } from "@/lib/discord/roles/load";
import { bySlot, MAIN_SLOTS, TIER_SLOTS, TWITCH_ROLE_SLOTS, TWITCH_ROLES, type TwitchRoleSlot } from "@/lib/discord/roles/twitch-roles";

type RoleIds = Record<TwitchRoleSlot, string | null>;

interface TwitchRolesFormProps {
  guildId: string;
  /** Whether Twitch roles is on. */
  enabled: boolean;
  roles: RolesPage["twitchRoles"];
  needsTwitch: RolesPage["needsTwitch"];
}

/** What saving does to the people who have the role now, and what comes after it. */
function whatHappens(saved: string | null, picked: string | null, needsTwitch: boolean): string | null {
  if (picked === saved) return null;
  if (!picked) return "Once you save, everybody who got the role this way loses it. Who already had it before keeps it.";
  if (saved) return "Once you save, everybody who got the old role this way loses it, and gets the new one.";
  return needsTwitch ? "Twitch asks for your OK once, after you save." : null;
}

/** Which role somebody gets for what they are on Twitch. */
export function TwitchRolesForm({ guildId, enabled, roles, needsTwitch }: TwitchRolesFormProps) {
  const saved = bySlot((slot) => roles[slot].roleId);
  const form = useSettingsForm<RoleIds>({
    saved,
    save: (draft) => {
      const changed = TWITCH_ROLE_SLOTS.filter((slot) => draft[slot] !== saved[slot]);
      return saveDiscordTwitchRoles({ guildId, roles: Object.fromEntries(changed.map((slot) => [slot, draft[slot]])) });
    },
    done: enabled ? "Saved. Connected viewers get their roles in the next few minutes." : "Saved. Switch Twitch roles on to start giving them.",
  });

  const row = (slot: TwitchRoleSlot) => (
    <TwitchRoleRow
      key={slot}
      slot={slot}
      value={form.draft[slot]}
      onChange={(roleId) => form.change({ [slot]: roleId })}
      disabled={form.pending}
      note={whatHappens(saved[slot], form.draft[slot], needsTwitch.includes(slot))}
      problems={form.draft[slot] === saved[slot] ? roles[slot].problems : []}
    />
  );

  return (
    <Card className="gap-4 p-4">
      <SettingsFormFrame form={form}>
        <div className="divide-y">{MAIN_SLOTS.map(row)}</div>
        <Collapsible defaultOpen={TIER_SLOTS.some((slot) => saved[slot] !== null)} className="space-y-3">
          <CollapsibleTrigger className="group text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex min-h-11 items-center gap-1 rounded text-sm outline-none focus-visible:ring-[3px] md:min-h-8">
            <ChevronDown aria-hidden className="h-4 w-4 transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" /> A role per sub tier
          </CollapsibleTrigger>
          <CollapsibleContent className="space-y-3">
            <p className="text-muted-foreground text-sm" data-record="true">
              These come on top of the role for all subs. When somebody goes from tier 1 to tier 3, the tier role changes with
              them.
            </p>
            <div className="divide-y">{TIER_SLOTS.map(row)}</div>
          </CollapsibleContent>
        </Collapsible>
        <p className="text-muted-foreground text-xs" data-record="true">
          We look at Twitch every 15 minutes, so a role can take that long to come or go. Switch Twitch roles off, and
          everybody loses the roles they got for these.
        </p>
      </SettingsFormFrame>
    </Card>
  );
}

interface TwitchRoleRowProps {
  slot: TwitchRoleSlot;
  value: string | null;
  onChange(roleId: string | null): void;
  disabled: boolean;
  note: string | null;
  problems: string[];
}

function TwitchRoleRow({ slot, value, onChange, disabled, note, problems }: TwitchRoleRowProps) {
  const id = useId();
  const { label, hint, reason } = TWITCH_ROLES[slot];
  return (
    <SettingRow htmlFor={id} label={label} hint={hint}>
      <div className="w-full min-w-0 space-y-1.5">
        <RolePicker id={id} value={value} onChange={onChange} disabled={disabled} placeholder="No role" forModerators={reason.kind === "moderator"} />
        {note && <PickerNote>{note}</PickerNote>}
        <ProblemList problems={problems} />
      </div>
    </SettingRow>
  );
}
