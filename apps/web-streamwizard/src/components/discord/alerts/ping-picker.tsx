"use client";

import type { AlertPing } from "@repo/discord-message/alerts";
import { ListPicker } from "@/components/discord/parts/list-picker";

const NOBODY = { value: "nobody", label: "Nobody" };
const EVERYBODY = [
  { value: "here", label: "@here, everybody who is online" },
  { value: "everyone", label: "@everyone" },
];

interface PingPickerProps {
  id: string;
  value: AlertPing;
  onChange(value: AlertPing): void;
  disabled?: boolean;
}

/** Who a post pings: nobody, a role of the server, or everybody. */
export function PingPicker({ id, value, onChange, disabled }: PingPickerProps) {
  return (
    <ListPicker
      id={id}
      value={value ?? NOBODY.value}
      onChange={(next) => onChange(next === null || next === NOBODY.value ? null : next)}
      disabled={disabled}
      what="role"
      many="roles"
      always={[NOBODY, ...EVERYBODY]}
      pick={({ roles }) => [NOBODY, ...roles.map(({ value: role, label, color }) => ({ value: role, label, color })), ...EVERYBODY]}
      empty="No role by that name."
      missing="This role was deleted in Discord, so the alert pings nobody. Pick another one."
    />
  );
}
