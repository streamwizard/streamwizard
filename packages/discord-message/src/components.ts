import type { DiscordAllowedMentions, DiscordMessageComponent } from "@repo/discord-api";

// A message with this flag is built from components alone: it has no content
// and no embeds. Discord never takes the flag off again, so a message stays in
// the style it was posted in.

/** Discord's IS_COMPONENTS_V2 message flag. */
export const COMPONENTS_V2_FLAG = 1 << 15;

/** A new-style message as Discord's API takes it, to send or to edit with. */
export interface ComponentsPayload {
  flags: number;
  components: DiscordMessageComponent[];
  allowed_mentions: DiscordAllowedMentions;
}

/** A new-style message that pings nobody, whatever its text says. */
export const silentPayload = (components: DiscordMessageComponent[]): ComponentsPayload => ({
  flags: COMPONENTS_V2_FLAG,
  components,
  allowed_mentions: { parse: [] },
});

/** The places a component can hold others in. */
interface Nesting {
  components?: readonly object[];
  accessory?: object;
  items?: readonly { components?: readonly object[] }[];
}

/** How many components Discord counts: every nested one too, but not the parts of a fold-out themselves. */
export function countComponents(components: readonly object[]): number {
  let total = 0;
  for (const component of components as readonly Nesting[]) {
    total += 1 + countComponents(component.components ?? []) + (component.accessory ? 1 : 0);
    for (const item of component.items ?? []) total += countComponents(item.components ?? []);
  }
  return total;
}

/** Characters in all text of a new-style message, which Discord caps for the message as a whole. */
export function countText(components: readonly DiscordMessageComponent[]): number {
  let total = 0;
  for (const component of components) {
    if (component.type === 10) total += component.content.length;
    else if (component.type === 9 || component.type === 17) total += countText(component.components);
    else if (component.type === 24) total += component.items.reduce((sum, item) => sum + countText(item.components), 0);
  }
  return total;
}
