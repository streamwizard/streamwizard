"use client";

import {
  Button,
  cn,
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@repo/ui";
import { DISCORD_TWITCH_ROLES, type DiscordWho } from "@repo/commands/schema";
import { AUDIENCE_ROLE_LABELS, AUDIENCE_ROLES, type AudienceRole } from "@repo/workflows/audience/schema";
import { ChevronsUpDown } from "lucide-react";
import { type ReactNode, Suspense, use } from "react";
import { toggleRole } from "@/components/shared/fields/audience-value";
import { ROLE_ICONS } from "@/components/shared/fields/role-chips";
import { rolesOf, toggleDiscordWho, toggleListed } from "@/lib/commands/discord-who";
import type { DiscordOptions } from "@/lib/workflows/discord-choices";

type MenuProps = {
  /** What is being picked, for a screen reader. */
  label: string;
  /** Who can use it now, in a few words. */
  now: string;
  children: ReactNode;
};

function Menu({ label, now, children }: MenuProps) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button type="button" variant="outline" aria-label={`${label}: ${now}`} className="h-11 w-full min-w-0 justify-between font-normal md:h-9">
          <span className="truncate">{now}</span>
          <ChevronsUpDown className="text-muted-foreground" aria-hidden />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" collisionPadding={8} className="max-h-[min(24rem,var(--radix-dropdown-menu-content-available-height))] min-w-56 max-w-72">
        {children}
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

type PickProps = { on: boolean; onChange(on: boolean): void; children: ReactNode };

function Pick({ on, onChange, children }: PickProps) {
  return (
    <DropdownMenuCheckboxItem
      checked={on}
      onCheckedChange={onChange}
      // Stays open, to pick more than one.
      onSelect={(event) => event.preventDefault()}
      className="min-h-11 md:min-h-8"
    >
      {children}
    </DropdownMenuCheckboxItem>
  );
}

function RolePick({ role, ...pick }: { role: AudienceRole } & Omit<PickProps, "children">) {
  const Icon = ROLE_ICONS[role];
  return (
    <Pick {...pick}>
      <Icon className="text-muted-foreground" aria-hidden /> {AUDIENCE_ROLE_LABELS[role]}
    </Pick>
  );
}

const MenuNote = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground max-w-64 px-2 py-1.5 text-xs">{children}</p>;

const LABEL = "text-muted-foreground text-xs font-normal";

type TwitchWhoMenuProps = { now: string; roles: AudienceRole[]; onUpdate(change: (now: AudienceRole[]) => AudienceRole[]): void };

export function TwitchWhoMenu({ now, roles, onUpdate }: TwitchWhoMenuProps) {
  const pick = (role: AudienceRole) => <RolePick key={role} role={role} on={roles.includes(role)} onChange={(on) => onUpdate((picked) => toggleRole(picked, role, on))} />;
  return (
    <Menu label="Who can use it on Twitch" now={now}>
      {pick("everyone")}
      <DropdownMenuSeparator />
      {/* The streamer always can, so there is nothing to pick about them. */}
      {AUDIENCE_ROLES.filter((role) => role !== "everyone" && role !== "broadcaster").map(pick)}
    </Menu>
  );
}

type DiscordWhoMenuProps = { now: string; value: DiscordWho; discord: DiscordOptions; onUpdate(change: (now: DiscordWho) => DiscordWho): void };

export function DiscordWhoMenu({ now, value, discord, onUpdate }: DiscordWhoMenuProps) {
  return (
    <Menu label="Who can use it on Discord" now={now}>
      <RolePick role="everyone" on={value.everyone} onChange={(on) => onUpdate((who) => toggleDiscordWho(who, "everyone", on))} />
      <DropdownMenuSeparator />
      <DropdownMenuLabel className={LABEL}>Who they are on Twitch</DropdownMenuLabel>
      {DISCORD_TWITCH_ROLES.map((role) => (
        <RolePick key={role} role={role} on={value.twitchRoles.includes(role)} onChange={(on) => onUpdate((who) => toggleDiscordWho(who, role, on))} />
      ))}
      <DropdownMenuSeparator />
      <DropdownMenuLabel className={LABEL}>Discord roles</DropdownMenuLabel>
      {discord.servers === null ? (
        <MenuNote>Couldn&apos;t load your Discord roles. Reload the page in a minute. What you picked is still set.</MenuNote>
      ) : (
        <Suspense fallback={<DropdownMenuItem disabled>Asking Discord for your roles…</DropdownMenuItem>}>
          <ServerRoles value={value} choices={discord.choices} onUpdate={onUpdate} />
        </Suspense>
      )}
    </Menu>
  );
}

function ServerRoles({ value, choices, onUpdate }: Pick<DiscordWhoMenuProps, "value" | "onUpdate"> & Pick<DiscordOptions, "choices">) {
  const servers = use(choices);
  const { roles, problems, unknown } = rolesOf(servers);
  const gone = value.roleIds.filter((roleId) => !roles.some(({ id }) => id === roleId)).map((id) => ({ id, name: unknown, color: null, server: "" }));
  const all = [...roles, ...gone];
  return (
    <>
      {all.map(({ id, name, color, server }) => (
        <Pick key={id} on={value.roleIds.includes(id)} onChange={(on) => onUpdate((who) => toggleListed(who, "roleIds", id, on))}>
          <span className={cn("size-2.5 shrink-0 rounded-full", !color && "bg-muted-foreground")} style={color ? { backgroundColor: color } : undefined} aria-hidden />
          <span className="min-w-0 truncate">{name}</span>
          {servers.length > 1 && server && <span className="text-muted-foreground ml-auto shrink-0 pl-3 text-xs">{server}</span>}
        </Pick>
      ))}
      {all.length === 0 && problems.length === 0 && <MenuNote>Your server has no roles yet.</MenuNote>}
      {problems.map((problem) => (
        <MenuNote key={problem}>{problem}</MenuNote>
      ))}
    </>
  );
}
