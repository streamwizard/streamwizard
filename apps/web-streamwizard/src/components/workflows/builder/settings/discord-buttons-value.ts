import { DISCORD_BUTTON_STYLES, type DiscordButton } from "@repo/workflows/catalog/discord-fields";

const asText = (value: unknown): string => (typeof value === "string" ? value : "");

/** An id no other button of the message has: it goes in the button in Discord, so it never changes afterwards. */
function freeId(taken: ReadonlySet<string>): string {
  let n = taken.size + 1;
  while (taken.has(`b${n}`)) n++;
  return `b${n}`;
}

/** The stored buttons, which may be half filled in. One without an id of its own gets one, so it can be edited. */
export function readButtons(value: unknown): DiscordButton[] {
  const stored = Array.isArray(value) ? value.filter((button) => button !== null && typeof button === "object") : [];
  const taken = new Set<string>();
  return (stored as Record<string, unknown>[]).map((button) => {
    const own = asText(button.id);
    const id = own && !taken.has(own) ? own : freeId(taken);
    taken.add(id);
    return {
      id,
      label: asText(button.label),
      name: asText(button.name),
      style: DISCORD_BUTTON_STYLES.find((style) => style === button.style) ?? "secondary",
    };
  });
}

export const newButton = (buttons: readonly DiscordButton[]): DiscordButton => ({
  id: freeId(new Set(buttons.map((button) => button.id))),
  label: "",
  name: "",
  style: "secondary",
});
