"use client";

import { Badge } from "@repo/ui";
import { AUDIENCE_ROLE_LABELS } from "@repo/workflows/audience/schema";
import { COMMAND_LIMITS, DISCORD_TWITCH_ROLES, type DiscordWho as Who } from "@repo/commands/schema";
import { X } from "lucide-react";
import { type ReactNode, Suspense, use } from "react";
import { AudienceDetails } from "@/components/shared/fields/audience-details";
import { OptionPicker, type PickerOption } from "@/components/shared/fields/option-picker";
import { RoleChips } from "@/components/shared/fields/role-chips";
import type { DiscordOptions } from "@/lib/workflows/discord-choices";

type WhoProps = { value: Who; onUpdate(change: (now: Who) => Who): void };

const toggled = <T,>(list: readonly T[], item: T, on: boolean): T[] => (on ? [...list.filter((other) => other !== item), item] : list.filter((other) => other !== item));

function RoleList({ value, onUpdate, choices }: WhoProps & { choices: DiscordOptions["choices"] }) {
  const servers = use(choices);
  const roles = servers.flatMap((server) => server.roles.map((role) => ({ ...role, server: server.name })));
  const problems = servers.flatMap(({ name, problem }) => (problem ? [`${name}: ${problem}`] : []));
  const options: PickerOption[] = roles
    .filter(({ id }) => !value.roleIds.includes(id))
    .map(({ id, name, color, server }) => ({ value: id, label: name, color: color ?? undefined, group: servers.length > 1 ? server : undefined }));
  const set = (roleId: string, on: boolean) => onUpdate((now) => ({ ...now, roleIds: toggled(now.roleIds, roleId, on) }));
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

const TWITCH_ROLES = DISCORD_TWITCH_ROLES.map((value) => ({ value, label: AUDIENCE_ROLE_LABELS[value] }));

/** Which people in Discord: roles of the server, or what somebody is on Twitch. */
export function DiscordWho({ value, discord, onUpdate }: WhoProps & { discord: DiscordOptions }) {
  return (
    <>
      <div className="space-y-2">
        <h5 className="text-sm">With one of these Discord roles</h5>
        {discord.servers === null ? (
          <Note>Couldn&apos;t load your Discord servers. Reload the page in a minute. What you picked is still set.</Note>
        ) : (
          <Suspense fallback={<Note>Asking Discord for your roles…</Note>}>
            <RoleList value={value} onUpdate={onUpdate} choices={discord.choices} />
          </Suspense>
        )}
      </div>
      <div className="space-y-3">
        <h5 className="text-sm">Or one of these on Twitch</h5>
        <RoleChips
          label="Who they are on Twitch"
          options={TWITCH_ROLES}
          picked={value.twitchRoles}
          onToggle={(role, on) => onUpdate((now) => ({ ...now, twitchRoles: toggled(now.twitchRoles, role, on) }))}
        />
        <AudienceDetails
          roles={value.twitchRoles}
          value={{ minSubTier: value.minSubTier, minFollowDays: value.minFollowDays }}
          onChange={(patch) => onUpdate((now) => ({ ...now, ...patch }))}
        />
        {value.twitchRoles.length > 0 && <Note>They have to connect Twitch to Discord once. The bot gives them the button.</Note>}
      </div>
    </>
  );
}
