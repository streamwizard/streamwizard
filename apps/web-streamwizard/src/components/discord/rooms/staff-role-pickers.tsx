"use client";

import { Suspense } from "react";
import { MultiPicker } from "@repo/ui/components/discord/pickers";
import { ListPicker, type ListPickerProps, PickerNote } from "@/components/discord/parts/list-picker";
import { useServerOptions } from "@/components/discord/parts/server-options";

// Roles that people already have. Any role will do: under the picker of a team,
// <GivenRoleWarnings> says it when the bot gives one of them to people by itself.

export function StaffRolePicker(props: ListPickerProps) {
  return (
    <ListPicker
      placeholder="Pick a role"
      {...props}
      what="role"
      many="roles"
      pick={({ roles }) => roles.map(({ value, label, color }) => ({ value, label, color }))}
      empty="No role by that name."
      missing="This role was deleted in Discord. Pick another one."
    />
  );
}

interface StaffRolesPickerProps {
  id: string;
  value: string[];
  onChange(value: string[]): void;
  disabled?: boolean;
}

function RolesFromDiscord({ value, ...picker }: StaffRolesPickerProps) {
  const answer = useServerOptions();
  if (answer.status === "unread") return <PickerNote>{answer.text}</PickerNote>;
  return (
    <MultiPicker {...picker} value={value} options={answer.roles.map(({ value: id, label, color }) => ({ value: id, label, color }))} placeholder="Pick roles" emptyText="No role by that name." missingText="Deleted role" />
  );
}

/** Several of them. */
export function StaffRolesPicker(props: StaffRolesPickerProps) {
  return (
    <div className="w-full min-w-0">
      <Suspense fallback={<PickerNote>Asking Discord for your roles…</PickerNote>}>
        <RolesFromDiscord {...props} />
      </Suspense>
    </div>
  );
}
