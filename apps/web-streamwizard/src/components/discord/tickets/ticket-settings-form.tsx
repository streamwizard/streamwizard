"use client";

import { Card, Switch } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { TICKET_LIMIT_MAX } from "@repo/supabase/queries/tickets/config";
import { saveDiscordTicketSettings } from "@/actions/discord/tickets";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { GivenRoleWarnings } from "@/components/discord/parts/given-roles";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { MoreOptions } from "@/components/discord/rooms/more-options";
import { StaffRolePicker, StaffRolesPicker } from "@/components/discord/rooms/staff-role-pickers";
import { teamWarnings } from "@/lib/discord/tickets/role-warnings";
import { fromLimitDraft, toLimitDraft } from "@/lib/discord/tickets/subject-form";
import { type TicketSettingsForm as Settings, ticketSettingsSchema } from "@/schemas/discord/tickets";
import { LimitInput } from "./fields";
import { RoleWarnings } from "./role-warnings";

interface TicketSettingsFormProps {
  guildId: string;
  saved: Settings;
}

/** What is typed or picked, before it is checked. */
type Draft = Omit<Settings, "staffRoleId" | "maxOpenPerMember"> & { staffRoleId: string | null; maxOpenPerMember: string };

/** Who answers tickets, where their channels go, and who can't open one. */
export function TicketSettingsForm({ guildId, saved }: TicketSettingsFormProps) {
  const input = ({ staffRoleId, maxOpenPerMember, ...draft }: Draft) => ({
    guildId,
    ...draft,
    staffRoleId: staffRoleId ?? "",
    maxOpenPerMember: fromLimitDraft(maxOpenPerMember),
  });
  const form = useSettingsForm<Draft>({
    saved: { ...saved, maxOpenPerMember: toLimitDraft(saved.maxOpenPerMember) },
    save: (draft) => saveDiscordTicketSettings(input(draft)),
    check: (draft) => ticketSettingsSchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: "Saved.",
  });
  const { draft, change, pending } = form;

  return (
    <Card className="gap-0 p-4">
      <SettingsFormFrame form={form}>
        <div>
          <SettingRow htmlFor="tickets-staff" label="Who answers tickets" hint="Everybody with this role sees new tickets. When you change it, close the tickets that are open now yourself.">
            <StaffRolePicker id="tickets-staff" value={draft.staffRoleId} disabled={pending} onChange={(staffRoleId) => change({ staffRoleId })} />
          </SettingRow>
          <SettingRow htmlFor="tickets-category" label="Where ticket channels go" hint="Tickets that are open now stay where they are.">
            <ChannelPicker
              id="tickets-category"
              kinds={["category"]}
              value={draft.discordCategoryId}
              placeholder="A new category named Tickets"
              disabled={pending}
              onChange={(discordCategoryId) => change({ discordCategoryId })}
            />
          </SettingRow>
        </div>
        <GivenRoleWarnings of="tickets" picked={draft.staffRoleId ? [draft.staffRoleId] : []} />
        <RoleWarnings find={(now) => teamWarnings({ staff: draft.staffRoleId, blocked: draft.blockedRoleIds }, now)} />
        <MoreOptions>
          <div>
            <SettingRow htmlFor="tickets-blocked" label="Who can't open a ticket" hint="Everybody with one of these roles.">
              <StaffRolesPicker id="tickets-blocked" value={draft.blockedRoleIds} disabled={pending} onChange={(blockedRoleIds) => change({ blockedRoleIds })} />
            </SettingRow>
            <SettingRow htmlFor="tickets-max" label="Open tickets per person" hint="Leave it empty for as many as they like.">
              <LimitInput id="tickets-max" value={draft.maxOpenPerMember} max={TICKET_LIMIT_MAX} disabled={pending} onChange={(maxOpenPerMember) => change({ maxOpenPerMember })} />
            </SettingRow>
            <SettingRow
              htmlFor="tickets-hide"
              label="Hide a claimed ticket from the rest of your team"
              hint="Once somebody presses Claim, only they and the person who opened it see the ticket. You and your administrators always do. Pressing Release shows it again."
            >
              <Switch id="tickets-hide" checked={draft.hideTaken} disabled={pending} onCheckedChange={(hideTaken) => change({ hideTaken })} />
            </SettingRow>
          </div>
        </MoreOptions>
      </SettingsFormFrame>
    </Card>
  );
}
