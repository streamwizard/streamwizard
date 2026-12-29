"use client";

import { useId, useState } from "react";
import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { createMenuRole, DISCORD_LIMITS, moveById, type MenuRole, type RoleMenuElement } from "@repo/discord-message";
import { discordEmojiSchema } from "@repo/schemas/discord-emoji";
import { Button } from "../../ui/button";
import { Input } from "../../ui/input";
import { Label } from "../../ui/label";
import { EmojiPicker } from "../emoji-picker";
import { PickField } from "../pick-field";
import type { ButtonChoices } from "../types";
import { Choice, Group, Note, Panel, PanelFooter } from "./panel-parts";

type Roles = NonNullable<ButtonChoices["roles"]>;

interface RoleMenuPanelProps {
  menu: RoleMenuElement;
  place?: string;
  /** The roles the bot can give here. */
  roles: Roles;
  disabled?: boolean;
  className?: string;
  onChange: (patch: Partial<Omit<RoleMenuElement, "id" | "type">>) => void;
}

/** What a role dropdown says and which roles are in it, one role at a time. */
export function RoleMenuPanel({ menu, place, roles, disabled, className, onChange }: RoleMenuPanelProps) {
  const id = useId();
  const [pickedId, setPickedId] = useState<string | null>(null);
  const at = Math.max(0, menu.roles.findIndex((role) => role.id === pickedId));
  const picked = menu.roles[at];
  const before = menu.roles[at - 1];
  const after = menu.roles[at + 1];
  const move = (over: MenuRole) => {
    if (!picked) return;
    // The first one is shown without being picked, and has to stay in view.
    setPickedId(picked.id);
    onChange({ roles: moveById(menu.roles, picked.id, over.id) });
  };

  return (
    <Panel title="Role dropdown" place={place} disabled={disabled} className={className}>
      <div className="space-y-1.5">
        <Label htmlFor={id} className="text-xs">
          Text when nothing is picked
        </Label>
        <Input id={id} value={menu.placeholder} maxLength={DISCORD_LIMITS.menuPlaceholder} placeholder="Pick your roles" className="h-8" onChange={(e) => onChange({ placeholder: e.target.value })} />
      </div>
      <Group label="How many roles can somebody have" className="grid grid-cols-2">
        <Choice picked={!menu.onlyOne} onClick={() => onChange({ onlyOne: false })}>
          As many as they want
        </Choice>
        <Choice picked={menu.onlyOne} onClick={() => onChange({ onlyOne: true })}>
          Only one
        </Choice>
      </Group>
      <Note>{menu.onlyOne ? "Picking another role takes the old one off." : "What somebody doesn't pick comes off, so they pick everything they want at once."}</Note>

      {menu.roles.length > 0 && (
        <div className="border-t pt-3">
          <Group label="Roles in the list">
            {menu.roles.map((role) => (
              <Choice key={role.id} picked={role.id === picked?.id} className="max-w-full" onClick={() => setPickedId(role.id)}>
                <span className="truncate">{[role.emoji, role.label.trim() || "No name"].filter(Boolean).join(" ")}</span>
              </Choice>
            ))}
          </Group>
        </div>
      )}
      {picked && (
        <RoleForm
          key={picked.id}
          role={picked}
          // Discord takes a role once in a list.
          roles={roles.filter((role) => role.id === picked.roleId || !menu.roles.some(({ roleId }) => roleId === role.id))}
          onChange={(next) => onChange({ roles: menu.roles.map((role) => (role.id === next.id ? next : role)) })}
        />
      )}
      {picked && (
        <div className="flex flex-wrap items-center justify-between gap-1">
          <div className="flex gap-1">
            <Button variant="outline" size="sm" disabled={!before} aria-label="Move this role up" onClick={() => before && move(before)}>
              <ArrowUp />
            </Button>
            <Button variant="outline" size="sm" disabled={!after} aria-label="Move this role down" onClick={() => after && move(after)}>
              <ArrowDown />
            </Button>
          </div>
          <Button variant="ghost" size="sm" onClick={() => onChange({ roles: menu.roles.filter((role) => role.id !== picked.id) })}>
            <Trash2 /> Remove role
          </Button>
        </div>
      )}
      <PanelFooter>
        {menu.roles.length < DISCORD_LIMITS.menuRoles ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const added = createMenuRole();
              onChange({ roles: [...menu.roles, added] });
              setPickedId(added.id);
            }}
          >
            <Plus /> Add a role
          </Button>
        ) : (
          <Note>Discord allows {DISCORD_LIMITS.menuRoles} roles in a dropdown. Add another dropdown for more.</Note>
        )}
      </PanelFooter>
    </Panel>
  );
}

/** The role with another one picked. It takes that name too, unless somebody typed one. */
export function withRole(role: MenuRole, roleId: string, roles: Roles): MenuRole {
  const nameOf = (id: string) => roles.find((other) => other.id === id)?.name;
  const isTheirs = role.label.trim() !== "" && role.label !== nameOf(role.roleId);
  return { ...role, roleId, label: isTheirs ? role.label : (nameOf(roleId) ?? role.label).slice(0, DISCORD_LIMITS.menuLabel) };
}

function RoleForm({ role, roles, onChange }: { role: MenuRole; roles: Roles; onChange: (next: MenuRole) => void }) {
  const id = useId();
  const badEmoji = !discordEmojiSchema.safeParse(role.emoji).success;
  return (
    <div className="space-y-3">
      <PickField
        label="Role"
        value={role.roleId}
        options={roles.map(({ id: value, name }) => ({ value, label: name }))}
        placeholder="Pick a role"
        gone="This role isn't in the list any more. Pick another one."
        hint={roles.length > 0 ? undefined : "There are no roles to pick."}
        onChange={(roleId) => onChange(withRole(role, roleId, roles))}
      />
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-label`} className="text-xs">
          Name in the list
        </Label>
        <Input id={`${id}-label`} value={role.label} maxLength={DISCORD_LIMITS.menuLabel} className="h-8" onChange={(e) => onChange({ ...role, label: e.target.value })} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-description`} className="text-xs">
          Short text under it (optional)
        </Label>
        <Input
          id={`${id}-description`}
          value={role.description}
          maxLength={DISCORD_LIMITS.menuDescription}
          placeholder="Get a ping when we play"
          className="h-8"
          onChange={(e) => onChange({ ...role, description: e.target.value })}
        />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-emoji`} className="text-xs">
          Emoji (optional)
        </Label>
        <div className="flex items-center gap-1.5">
          <Input
            id={`${id}-emoji`}
            value={role.emoji}
            maxLength={64}
            aria-invalid={badEmoji || undefined}
            aria-describedby={badEmoji ? `${id}-emoji-error` : undefined}
            className="h-8 w-28"
            onChange={(e) => onChange({ ...role, emoji: e.target.value.trim() })}
          />
          <EmojiPicker onPick={(emoji) => onChange({ ...role, emoji })} />
        </div>
        {badEmoji && (
          <p id={`${id}-emoji-error`} className="text-xs text-destructive">
            Use one emoji, or leave it empty.
          </p>
        )}
      </div>
    </div>
  );
}
