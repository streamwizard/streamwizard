"use client";

import { Badge, Checkbox, Label } from "@repo/ui";
import { COMMAND_LIMITS, DISCORD_TWITCH_ROLES, type DiscordWho } from "@repo/commands/schema";
import { X } from "lucide-react";
import { type ReactNode, Suspense, use } from "react";
import { OptionPicker, type PickerOption } from "@/components/shared/fields/option-picker";
import { DISCORD_ROLE_LABELS } from "@/lib/commands/describe";
import type { DiscordOptions } from "@/lib/workflows/discord-choices";

type WhoProps = { id: string; value: DiscordWho; onUpdate(change: (now: DiscordWho) => DiscordWho): void };

function Tick({ id, label, checked, onChange }: { id: string; label: string; checked: boolean; onChange(on: boolean): void }) {
  return (
    <div className="flex items-center gap-2">
      <Checkbox id={id} checked={checked} onCheckedChange={(on) => onChange(on === true)} />
      <Label htmlFor={id} className="text-sm font-normal">
        {label}
      </Label>
    </div>
  );
}

/** Ticks or unticks something else than "Everyone", which it replaces. */
const toggled = <T,>(list: readonly T[], item: T, on: boolean): T[] => (on ? [...list.filter((other) => other !== item), item] : list.filter((other) => other !== item));

function RoleList({ value, onUpdate, choices }: Omit<WhoProps, "id"> & { choices: DiscordOptions["choices"] }) {
  const servers = use(choices);
  const roles = servers.flatMap((server) => server.roles.map((role) => ({ ...role, server: server.name })));
  const problems = servers.flatMap(({ name, problem }) => (problem ? [`${name}: ${problem}`] : []));
  const options: PickerOption[] = roles
    .filter(({ id }) => !value.roleIds.includes(id))
    .map(({ id, name, color, server }) => ({ value: id, label: name, color: color ?? undefined, group: servers.length > 1 ? server : undefined }));
  const set = (roleId: string, on: boolean) => onUpdate((now) => ({ ...now, everyone: false, roleIds: toggled(now.roleIds, roleId, on) }));
  // Only gone for sure when every server gave its list.
  const unknown = problems.length > 0 ? "A role we can't see now" : "Deleted role";

  return (
    <div className="space-y-2">
      {value.roleIds.length > 0 && (
        <ul className="flex flex-wrap gap-1">
          {value.roleIds.map((roleId) => {
            const name = roles.find(({ id }) => id === roleId)?.name ?? unknown;
            return (
              <li key={roleId}>
                <Badge variant="secondary" className="gap-1 pr-0">
                  {name}
                  <button type="button" className="relative px-1.5 py-1 after:absolute after:-inset-2" aria-label={`Remove ${name}`} onClick={() => set(roleId, false)}>
                    <X className="size-3" aria-hidden />
                  </button>
                </Badge>
              </li>
            );
          })}
        </ul>
      )}
      {options.length > 0 && value.roleIds.length < COMMAND_LIMITS.roles && (
        <OptionPicker value={undefined} options={options} placeholder="Add a role" label="Discord role" className="h-11 md:h-9" onChange={(roleId) => set(roleId, true)} />
      )}
      {problems.map((problem) => (
        <Note key={problem}>{problem}</Note>
      ))}
    </div>
  );
}

const Note = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground text-sm">{children}</p>;

/** Who can use it in Discord: everyone, roles of the server, or what somebody is on Twitch. */
export function DiscordWhoField({ id, value, discord, onUpdate }: WhoProps & { discord: DiscordOptions }) {
  const nobody = !value.everyone && value.roleIds.length === 0 && value.twitchRoles.length === 0;
  return (
    <div className="space-y-4">
      <Tick
        id={`${id}-everyone`}
        label="Everyone"
        checked={value.everyone}
        onChange={(everyone) => onUpdate((now) => (everyone ? { everyone, roleIds: [], twitchRoles: [] } : { ...now, everyone }))}
      />
      <div className="space-y-2">
        <p className="text-sm font-medium">Your Discord roles</p>
        {discord.servers === null ? (
          <Note>Couldn&apos;t load your Discord servers. Reload the page in a minute. What you picked is still set.</Note>
        ) : (
          <Suspense fallback={<Note>Asking Discord for your roles…</Note>}>
            <RoleList value={value} onUpdate={onUpdate} choices={discord.choices} />
          </Suspense>
        )}
      </div>
      <div className="space-y-2">
        <p className="text-sm font-medium">From your Twitch</p>
        <div className="grid grid-cols-2 gap-2">
          {DISCORD_TWITCH_ROLES.map((role) => (
            <Tick
              key={role}
              id={`${id}-${role}`}
              label={DISCORD_ROLE_LABELS[role]}
              checked={value.twitchRoles.includes(role)}
              onChange={(on) => onUpdate((now) => ({ ...now, everyone: false, twitchRoles: toggled(now.twitchRoles, role, on) }))}
            />
          ))}
        </div>
        {value.twitchRoles.length > 0 && <Note>They have to connect Twitch to Discord once. The bot gives them the button.</Note>}
      </div>
      {nobody && <p className="text-sm">Only you can use it.</p>}
    </div>
  );
}
