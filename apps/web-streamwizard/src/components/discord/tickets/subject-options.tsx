"use client";

import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import { Button, Input, Label, Switch } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { placeholderFor, TICKET_CHANNEL_NAME_MAX, TICKET_CHANNEL_VARIABLES } from "@repo/discord-message";
import { TICKET_LIMIT_MAX } from "@repo/supabase/queries/tickets/config";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { GivenRoleWarnings } from "@/components/discord/parts/given-roles";
import { StaffRolesPicker } from "@/components/discord/rooms/staff-role-pickers";
import { asChannelName, exampleTicketChannel } from "@/lib/discord/tickets/channel-name";
import { SLOW_MODE_CHOICES, WAIT_CHOICES } from "@/lib/discord/tickets/limits";
import { OPENING_MAX } from "@/lib/discord/tickets/opening";
import { answeringWarnings, openingWarnings } from "@/lib/discord/tickets/role-warnings";
import type { SubjectDraft } from "@/lib/discord/tickets/subject-form";
import { OPENING_VARIABLES } from "@/lib/discord/tickets/texts";
import { BotText } from "./bot-text";
import { ChoiceSelect, LimitInput } from "./fields";
import { RoleWarnings } from "./role-warnings";

/** What the settings of the whole server say that a subject has to do with. */
export interface TeamSettings {
  staffRoleId: string;
  blockedRoleIds: readonly string[];
  /** People get a message when their ticket closes. It asks for the rating. */
  sendCopy: boolean;
}

interface SubjectOptionsProps {
  /** The id of a field. */
  id(field: string): string;
  draft: SubjectDraft;
  change(patch: Partial<SubjectDraft>): void;
  team: TeamSettings;
  disabled: boolean;
}

function Group({ title, children }: { title: string; children: ReactNode }) {
  return (
    <fieldset className="min-w-0 rounded-lg border p-4">
      <legend className="px-1 text-sm font-medium">{title}</legend>
      {children}
    </fieldset>
  );
}

/** What a subject can have of its own. All of it is fine as it is. */
export function SubjectOptions({ id, draft, change, team, disabled }: SubjectOptionsProps) {
  return (
    <>
      <Group title="Who can open one">
        <SettingRow htmlFor={id("required")} label="Only people with these roles" hint="They need all of them. Leave it empty for everybody.">
          <StaffRolesPicker id={id("required")} value={draft.requiredRoleIds} disabled={disabled} onChange={(requiredRoleIds) => change({ requiredRoleIds })} />
        </SettingRow>
        <RoleWarnings find={(now) => openingWarnings({ required: draft.requiredRoleIds, blocked: team.blockedRoleIds }, now)} />
        <SettingRow htmlFor={id("wait")} label="Wait before the next one" hint="How long before the same person can open another one about this.">
          <ChoiceSelect id={id("wait")} value={draft.waitSeconds} choices={WAIT_CHOICES} disabled={disabled} onChange={(waitSeconds) => change({ waitSeconds })} />
        </SettingRow>
        <SettingRow htmlFor={id("mine")} label="Open at once per person" hint="Counts only tickets about this.">
          <LimitInput id={id("mine")} value={draft.maxOpenPerMember} max={TICKET_LIMIT_MAX} disabled={disabled} onChange={(maxOpenPerMember) => change({ maxOpenPerMember })} />
        </SettingRow>
        <SettingRow htmlFor={id("together")} label="Open at once in your server" hint="When there are this many about this, nobody can open another one until one closes.">
          <LimitInput id={id("together")} value={draft.maxOpenTogether} max={TICKET_LIMIT_MAX} disabled={disabled} onChange={(maxOpenTogether) => change({ maxOpenTogether })} />
        </SettingRow>
      </Group>
      <Group title="Who answers">
        <SettingRow htmlFor={id("staff")} label="Also these roles" hint="They see and answer new tickets about this, next to your team.">
          <StaffRolesPicker id={id("staff")} value={draft.staffRoleIds} disabled={disabled} onChange={(staffRoleIds) => change({ staffRoleIds })} />
        </SettingRow>
        <SettingRow htmlFor={id("ping")} label="Who gets a ping" hint="When a ticket opens, or somebody asks to close it. Leave it empty to ping your team.">
          <StaffRolesPicker id={id("ping")} value={draft.pingRoleIds} disabled={disabled} onChange={(pingRoleIds) => change({ pingRoleIds })} />
        </SettingRow>
        <GivenRoleWarnings of="tickets" picked={draft.staffRoleIds} />
        <RoleWarnings
          find={(now) => answeringWarnings({ team: team.staffRoleId, staff: draft.staffRoleIds, pinged: draft.pingRoleIds, blocked: team.blockedRoleIds }, now)}
        />
        <SettingRow htmlFor={id("take")} label={'"Claim" button'} hint="One of your team takes the ticket, so everybody sees who is on it.">
          <Switch id={id("take")} checked={draft.canTake} disabled={disabled} onCheckedChange={(canTake) => change({ canTake })} />
        </SettingRow>
      </Group>
      <Group title="The ticket's channel">
        <div className="space-y-5 pb-3">
          <BotText
            id={id("opening")}
            label="First message"
            hint="Stands above what they answered. Tell them what happens next, or leave it empty."
            value={draft.opening}
            max={OPENING_MAX}
            variables={OPENING_VARIABLES}
            disabled={disabled}
            onChange={(opening) => change({ opening })}
          />
          <NameField id={id("channel-name")} value={draft.channelName} subject={draft.name} disabled={disabled} onChange={(channelName) => change({ channelName })} />
        </div>
        <SettingRow htmlFor={id("place")} label="Where the channel goes" hint="Tickets that are open now stay where they are.">
          <ChannelPicker
            id={id("place")}
            kinds={["category"]}
            value={draft.discordCategoryId}
            placeholder="With the other tickets"
            disabled={disabled}
            onChange={(discordCategoryId) => change({ discordCategoryId })}
          />
        </SettingRow>
        <SettingRow htmlFor={id("slow")} label="Slow mode" hint="How long people wait between two messages in the ticket.">
          <ChoiceSelect id={id("slow")} value={draft.slowModeSeconds} choices={SLOW_MODE_CHOICES} disabled={disabled} onChange={(slowModeSeconds) => change({ slowModeSeconds })} />
        </SettingRow>
      </Group>
    </>
  );
}

interface NameFieldProps {
  id: string;
  value: string;
  /** The name of the subject, for the example. */
  subject: string;
  onChange(value: string): void;
  disabled: boolean;
}

function NameField({ id, value, subject, onChange, disabled }: NameFieldProps) {
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>Name of the channel</Label>
      <Input id={id} value={value} maxLength={TICKET_CHANNEL_NAME_MAX} disabled={disabled} aria-describedby={`${id}-example`} onChange={(event) => onChange(asChannelName(event.target.value))} />
      <div className="flex flex-wrap gap-1.5">
        {TICKET_CHANNEL_VARIABLES.map(({ key, label }) => (
          <Button
            key={key}
            type="button"
            variant="outline"
            size="sm"
            className="h-9 px-2.5 text-xs md:h-7"
            disabled={disabled || value.length + placeholderFor(key).length + 1 > TICKET_CHANNEL_NAME_MAX}
            aria-label={`Add ${label} to the name`}
            onClick={() => onChange(value === "" || value.endsWith("-") ? value + placeholderFor(key) : `${value}-${placeholderFor(key)}`)}
          >
            <Plus aria-hidden className="size-3" />
            {label}
          </Button>
        ))}
      </div>
      <p id={`${id}-example`} className="text-muted-foreground text-xs break-words" data-record="true">
        For Wumpus it becomes: #{exampleTicketChannel(value, subject)}
      </p>
    </div>
  );
}
