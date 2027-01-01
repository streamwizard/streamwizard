"use client";

import type { ServerOptions } from "@/lib/discord/picker-options";
import { ListPicker, type ListPickerProps } from "./list-picker";

interface RolePickerProps extends ListPickerProps {
  /** Only for the role of the channel's Twitch moderators: that one may moderate. */
  forModerators?: boolean;
}

/** What a list of roles says. */
export const ROLE_LIST = {
  placeholder: "Pick a role",
  what: "role",
  many: "roles",
  empty: "No role by that name.",
  missing: "This role was deleted in Discord. Pick another one.",
};

export const roleChoices = ({ roles }: Extract<ServerOptions, { status: "ready" }>, forModerators = false) =>
  roles.map(({ value, label, color, notGiven, notGivenToMods }) => ({
    value,
    label,
    color,
    disabledReason: (forModerators ? notGivenToMods : notGiven) ?? undefined,
  }));

/** A role the bot gives. One it may not give is in the list too, greyed out with the reason. */
export function RolePicker({ forModerators = false, ...props }: RolePickerProps) {
  return <ListPicker {...ROLE_LIST} {...props} pick={(options) => roleChoices(options, forModerators)} />;
}
