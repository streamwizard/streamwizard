"use client";

import { AUDIENCE_LIMITS, AUDIENCE_ROLE_LABELS, AUDIENCE_ROLES, type Audience, type AudienceRole } from "@repo/workflows/audience/schema";
import { Badge, Button, Checkbox, Input, Label, Switch } from "@repo/ui";
import { Plus, X } from "lucide-react";
import { useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { lookupTwitchViewer } from "@/actions/twitch/search";
import { requestOrFail } from "@/lib/actions/guard-request";
import { readAudience, toggleRole, wholeUpTo } from "./audience-value";
import { OptionPicker } from "./option-picker";

const SUB_TIERS = [
  { value: "1", label: "Any tier" },
  { value: "2", label: "Tier 2 and up" },
  { value: "3", label: "Tier 3" },
];

/** The ones most streamers know. */
const MAIN_ROLES: readonly AudienceRole[] = ["everyone", "follower", "subscriber", "vip", "moderator"];

type AudienceFieldProps = {
  id: string;
  /** Only what most streamers need, for the command window. The rest shows once it is in use. */
  simple?: boolean;
  value: unknown;
  onUpdate(change: (now: Audience) => Audience): void;
};

type ListedUser = Audience["allowUsers"][number];

function UserList({
  label,
  users,
  onUpdate,
}: {
  label: string;
  users: ListedUser[];
  onUpdate(change: (now: ListedUser[]) => ListedUser[]): void;
}) {
  const [login, setLogin] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, startTransition] = useActionTransition();

  function add() {
    if (users.length >= AUDIENCE_LIMITS.listedUsers) {
      setError(`This list is full (${AUDIENCE_LIMITS.listedUsers} names). Remove one first.`);
      return;
    }
    startTransition(async () => {
      const { data, error: lookupError } = await requestOrFail(
        () => lookupTwitchViewer(login),
        (error) => ({ data: null, error }),
        "Couldn't check that name: StreamWizard didn't answer. Check your connection and try again.",
      );
      if (!data) {
        setError(lookupError);
        return;
      }
      setError(null);
      // The next name may be in the box already.
      setLogin((now) => (now === login ? "" : now));
      onUpdate((now) => (now.some((u) => u.id === data.id) ? now : [...now, data]));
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
              <button type="button" onClick={() => onUpdate((now) => now.filter((u) => u.id !== user.id))} aria-label={`Remove ${user.login}`}>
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
          aria-label={`${label}: Twitch name`}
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
export function AudienceField({ id, simple = false, value, onUpdate }: AudienceFieldProps) {
  const audience = readAudience(value);
  const update = (patch: Partial<Audience>) => onUpdate((now) => ({ ...now, ...patch }));
  const has = (role: AudienceRole) => audience.roles.includes(role);
  // "You" isn't a box there: the streamer can always use their own commands.
  const roles = simple ? AUDIENCE_ROLES.filter((role) => MAIN_ROLES.includes(role) || (has(role) && role !== "broadcaster")) : AUDIENCE_ROLES;
  const nobody = !roles.some(has);
  const [showsPeople, setShowsPeople] = useState(!simple || audience.allowUsers.length + audience.blockUsers.length > 0);

  return (
    <div className="space-y-4">
      <div className="grid grid-cols-2 gap-2">
        {roles.map((role) => (
          <div key={role} className="flex items-center gap-2">
            <Checkbox id={`${id}-${role}`} checked={has(role)} onCheckedChange={(on) => onUpdate((now) => ({ ...now, roles: toggleRole(now.roles, role, on === true) }))} />
            <Label htmlFor={`${id}-${role}`} className="text-sm font-normal" data-record="true">
              {AUDIENCE_ROLE_LABELS[role]}
            </Label>
          </div>
        ))}
      </div>
      {nobody && (simple ? <p className="text-sm">Only you can use it.</p> : <p className="text-xs text-red-600">Nobody is ticked yet. Tick who can use this.</p>)}

      {has("subscriber") && (
        <div className="grid grid-cols-2 gap-2">
          <div className="space-y-1">
            <Label className="text-xs">From tier</Label>
            <OptionPicker
              value={audience.minSubTier}
              options={SUB_TIERS}
              onChange={(tier) => update({ minSubTier: tier as Audience["minSubTier"] })}
            />
          </div>
          <div className="space-y-1">
            <Label className="text-xs">Subscribed at least (months)</Label>
            <Input
              type="number"
              min={0}
              max={AUDIENCE_LIMITS.subMonths}
              value={audience.minSubMonths}
              onChange={(e) => update({ minSubMonths: wholeUpTo(e.target.value, AUDIENCE_LIMITS.subMonths) })}
            />
          </div>
        </div>
      )}

      {has("follower") && (
        <div className="space-y-1">
          <Label className="text-xs">Following at least (days)</Label>
          <Input
            type="number"
            min={0}
            max={AUDIENCE_LIMITS.followDays}
            value={audience.minFollowDays}
            onChange={(e) => update({ minFollowDays: wholeUpTo(e.target.value, AUDIENCE_LIMITS.followDays) })}
          />
        </div>
      )}

      {showsPeople ? (
        <>
          <UserList
            label="Always allowed"
            users={audience.allowUsers}
            onUpdate={(change) => onUpdate((now) => ({ ...now, allowUsers: change(now.allowUsers) }))}
          />
          <UserList
            label="Never allowed"
            users={audience.blockUsers}
            onUpdate={(change) => onUpdate((now) => ({ ...now, blockUsers: change(now.blockUsers) }))}
          />
        </>
      ) : (
        <Button type="button" variant="ghost" size="sm" className="-ml-3 h-11 md:h-8" onClick={() => setShowsPeople(true)}>
          <Plus aria-hidden />
          Allow or block somebody by name
        </Button>
      )}

      {!simple && (
        <div className="flex items-center justify-between gap-2">
          <Label htmlFor={`${id}-shared`} className="text-sm font-normal">
            Also react to viewers from other channels in a shared chat
          </Label>
          <Switch id={`${id}-shared`} checked={audience.allowSharedChat} onCheckedChange={(allowSharedChat) => update({ allowSharedChat })} />
        </div>
      )}
    </div>
  );
}
