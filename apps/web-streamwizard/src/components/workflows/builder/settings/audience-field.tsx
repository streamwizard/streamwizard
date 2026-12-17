"use client";

import { AUDIENCE_ROLE_LABELS, AUDIENCE_ROLES, type Audience, AudienceSchema, type AudienceRole } from "@repo/workflows/audience/schema";
import { Badge, Button, Checkbox, Input, Label, NativeSelect, NativeSelectOption, Switch } from "@repo/ui";
import { X } from "lucide-react";
import { useState, useTransition } from "react";
import { lookupTwitchViewer } from "@/actions/twitch/search";

type AudienceFieldProps = {
  id: string;
  value: unknown;
  onChange(value: Audience): void;
};

type ListedUser = Audience["allowUsers"][number];

function readAudience(value: unknown): Audience {
  const parsed = AudienceSchema.safeParse(value ?? {});
  return parsed.success ? parsed.data : AudienceSchema.parse({});
}

function toggleRole(roles: AudienceRole[], role: AudienceRole, on: boolean): AudienceRole[] {
  if (role === "everyone") return on ? ["everyone"] : ["follower"];
  const rest = roles.filter((r) => r !== "everyone" && r !== role);
  const next = on ? [...rest, role] : rest;
  return next.length > 0 ? next : ["everyone"];
}

function UserList({
  label,
  users,
  onChange,
}: {
  label: string;
  users: ListedUser[];
  onChange(users: ListedUser[]): void;
}) {
  const [login, setLogin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useTransition();

  function add() {
    startTransition(async () => {
      const { data, error: lookupError } = await lookupTwitchViewer(login);
      if (!data) {
        setError(lookupError);
        return;
      }
      setError(null);
      setLogin("");
      if (!users.some((u) => u.id === data.id)) onChange([...users, data]);
    });
  }

  return (
    <div className="space-y-1.5">
      <Label className="text-xs" data-record="true">
        {label}
      </Label>
      {users.length > 0 && (
        <div className="flex flex-wrap gap-1">
          {users.map((user) => (
            <Badge key={user.id} variant="secondary" className="gap-1">
              {user.login}
              <button type="button" onClick={() => onChange(users.filter((u) => u.id !== user.id))} aria-label="Remove">
                <X className="h-3 w-3" />
              </button>
            </Badge>
          ))}
        </div>
      )}
      <div className="flex gap-2">
        <Input
          value={login}
          placeholder="Twitch name"
          onChange={(e) => setLogin(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && login.trim()) {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="outline" disabled={pending || !login.trim()} onClick={add}>
          Add
        </Button>
      </div>
      {error && <p className="text-xs text-red-600">{error}</p>}
    </div>
  );
}

/** "Who can use this?": roles, sub and follow age, and named viewers who are always or never allowed. */
export function AudienceField({ id, value, onChange }: AudienceFieldProps) {
  const audience = readAudience(value);
  const update = (patch: Partial<Audience>) => onChange({ ...audience, ...patch });
  const has = (role: AudienceRole) => audience.roles.includes(role);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        {AUDIENCE_ROLES.map((role) => (
          <div key={role} className="flex items-center gap-2">
            <Checkbox id={`${id}-${role}`} checked={has(role)} onCheckedChange={(on) => update({ roles: toggleRole(audience.roles, role, on === true) })} />
            <Label htmlFor={`${id}-${role}`} className="text-sm font-normal" data-record="true">
              {AUDIENCE_ROLE_LABELS[role]}
            </Label>
          </div>
        ))}
      </div>

      {has("subscriber") && (
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label className="text-xs">From tier</Label>
            <NativeSelect value={audience.minSubTier} onChange={(e) => update({ minSubTier: e.target.value as Audience["minSubTier"] })}>
              <NativeSelectOption value="1">Any tier</NativeSelectOption>
              <NativeSelectOption value="2">Tier 2 and up</NativeSelectOption>
              <NativeSelectOption value="3">Tier 3</NativeSelectOption>
            </NativeSelect>
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Subscribed at least (months)</Label>
            <Input type="number" min={0} max={240} value={audience.minSubMonths} onChange={(e) => update({ minSubMonths: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })} />
          </div>
        </div>
      )}

      {has("follower") && (
        <div className="space-y-1">
          <Label className="text-xs">Following at least (days)</Label>
          <Input type="number" min={0} max={3650} value={audience.minFollowDays} onChange={(e) => update({ minFollowDays: Math.max(0, Math.trunc(Number(e.target.value) || 0)) })} />
        </div>
      )}

      <UserList label="Always allowed" users={audience.allowUsers} onChange={(allowUsers) => update({ allowUsers })} />
      <UserList label="Never allowed" users={audience.blockUsers} onChange={(blockUsers) => update({ blockUsers })} />

      <div className="flex items-center justify-between gap-2">
        <Label htmlFor={`${id}-shared`} className="text-sm font-normal">
          Also react to viewers from other channels in a shared chat
        </Label>
        <Switch id={`${id}-shared`} checked={audience.allowSharedChat} onCheckedChange={(allowSharedChat) => update({ allowSharedChat })} />
      </div>
    </div>
  );
}
