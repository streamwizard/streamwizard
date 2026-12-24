import type { RoleOption } from "@/lib/discord/picker-options";

// Roles that are picked so that something can't work: nobody can open a
// ticket, or nobody sees one. It can still be saved, so it is said on the page.

/** What Discord said about the roles of the server. */
export interface RolesNow {
  roles: readonly Pick<RoleOption, "value" | "label">[];
  /** How many people have each role. Null: Discord didn't say. */
  members: Readonly<Record<string, number>> | null;
}

const nameOf = ({ roles }: RolesNow, id: string): string | null => roles.find(({ value }) => value === id)?.label ?? null;
const nobodyHas = ({ members }: RolesNow, id: string): boolean => members !== null && !members[id];

/** Why nobody can open a ticket about a subject that needs these roles. */
export function openingWarnings({ required, blocked }: { required: readonly string[]; blocked: readonly string[] }, now: RolesNow): string[] {
  return required.flatMap((id) => {
    const name = nameOf(now, id);
    if (name === null) return "Nobody can open this ticket: a role they need was deleted in Discord. Take it out.";
    if (blocked.includes(id)) return `Nobody can open this ticket: they need ${name}, and your settings say that role can't open tickets.`;
    if (nobodyHas(now, id)) return `Nobody can open this ticket right now: they need ${name}, and nobody has that role.`;
    return [];
  });
}

/** For the role that answers every ticket, and the roles that can't open one. */
export function teamWarnings({ staff, blocked }: { staff: string | null; blocked: readonly string[] }, now: RolesNow): string[] {
  const name = staff === null ? null : nameOf(now, staff);
  if (staff === null || name === null) return [];
  return [
    ...(nobodyHas(now, staff) ? [`Nobody has the role ${name} right now, so only you and your administrators see new tickets.`] : []),
    ...(blocked.includes(staff) ? [`Your team has the role ${name}, so they can't open a ticket themselves. Answering still works.`] : []),
  ];
}

/** For the extra roles of a subject. `team`: the role that answers every ticket. */
export function answeringWarnings(
  { team, staff, pinged, blocked }: { team: string; staff: readonly string[]; pinged: readonly string[]; blocked: readonly string[] },
  now: RolesNow,
): string[] {
  const sees = new Set([team, ...staff]);
  return [
    ...staff.flatMap((id) => {
      const name = nameOf(now, id);
      if (name === null) return "A role that answers these tickets was deleted in Discord. Take it out.";
      return blocked.includes(id) ? `People with the role ${name} can't open a ticket themselves. Answering still works.` : [];
    }),
    ...pinged.flatMap((id) => {
      const name = nameOf(now, id);
      if (name === null) return "A role that gets a ping was deleted in Discord. Take it out.";
      return sees.has(id) ? [] : `${name} gets a ping, but can't see these tickets. Add it to the roles that answer them too.`;
    }),
  ];
}
