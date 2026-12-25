"use client";

import { ListPicker, type ListPickerProps } from "./list-picker";

interface RolePickerProps extends ListPickerProps {
  /** Only for the role of the channel's Twitch moderators: that one may moderate. */
  forModerators?: boolean;
}

/** A role the bot gives. One it may not give is in the list too, greyed out with the reason. */
export function RolePicker({ forModerators = false, ...props }: RolePickerProps) {
  return (
    <ListPicker
      placeholder="Pick a role"
      {...props}
      what="role"
      many="roles"
      pick={({ roles }) =>
        roles.map(({ value, label, color, notGiven, notGivenToMods }) => ({
          value,
          label,
          color,
          disabledReason: (forModerators ? notGivenToMods : notGiven) ?? undefined,
        }))
      }
      empty="No role by that name."
      missing="This role was deleted in Discord. Pick another one."
    />
  );
}
