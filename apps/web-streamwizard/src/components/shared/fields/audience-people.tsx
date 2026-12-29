"use client";

import { AUDIENCE_LIMITS, type Audience } from "@repo/workflows/audience/schema";
import { Badge, Button, Input, Label } from "@repo/ui";
import { X } from "lucide-react";
import { useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { lookupTwitchViewer } from "@/actions/twitch/search";
import { requestOrFail } from "@/lib/actions/guard-request";

export type AudiencePartProps = { audience: Audience; onUpdate(change: (now: Audience) => Audience): void };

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
      <Label data-record="true">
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
          className="h-11 md:h-9"
          aria-label={`${label}: Twitch name`}
          onChange={(e) => setLogin(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter" && login.trim()) {
              e.preventDefault();
              add();
            }
          }}
        />
        <Button type="button" variant="outline" className="h-11 md:h-9" disabled={pending || !login.trim()} onClick={add}>
          Add
        </Button>
      </div>
      {error && <p className="text-destructive text-sm">{error}</p>}
    </div>
  );
}

/** Viewers by name, who are always or never allowed. */
export function AudiencePeople({ audience, onUpdate }: AudiencePartProps) {
  return (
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
  );
}
