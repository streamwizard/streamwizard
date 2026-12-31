import { DISCORD_LIMITS } from "@repo/discord-message";

// What /permissions view shows. A server can have more commands and roles than
// fit in one message, and Discord refuses a longer one.

const MAX = DISCORD_LIMITS.embedDescription;
/** One command with a lot of roles leaves room for the others. */
const LINE_MAX = 2000;

/** As many items as fit in `max` characters, always whole, and then `more` with how many are left. */
function fitItems(items: string[], separator: string, max: number, more: (left: number) => string): string {
  const all = items.join(separator);
  if (all.length <= max) return all;
  const room = max - more(items.length).length;
  let [text, shown] = ["", 0];
  for (const item of items) {
    const next = shown === 0 ? item : text + separator + item;
    if (next.length > room) break;
    [text, shown] = [next, shown + 1];
  }
  return text + more(items.length - shown);
}

const withRoles = (start: string, roleIds: string[], max: number): string =>
  start + fitItems(roleIds.map((id) => `<@&${id}>`), ", ", max - start.length, (left) => ` and ${left} more`);

/** Who may use one command. */
export const rolesOfCommand = (command: string, roleIds: string[]): string => withRoles(`\`/${command}\` is restricted to: `, roleIds, MAX);

/** Every restricted command with its roles, one per line. */
export const restrictedCommands = (byCommand: Map<string, string[]>): string =>
  fitItems([...byCommand].map(([command, roleIds]) => withRoles(`\`/${command}\` → `, roleIds, LINE_MAX)), "\n", MAX, (left) => `\nand ${left} more. Use \`/permissions view command:...\` to see one.`);
