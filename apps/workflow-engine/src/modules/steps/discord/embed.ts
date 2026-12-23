import type { DiscordEmbed } from "@repo/discord-api";
import { DISCORD_LIMITS } from "@repo/discord-message";
import type { DiscordEmbedConfig } from "@repo/workflows/catalog/discord";
import { cutText } from "@repo/workflows/lib/text";

/**
 * A "Post to Discord" embed as Discord takes it: every text filled in, cut
 * to Discord's limits, links kept only when they're https, and nothing sent
 * that would be empty. Pure; `fill` resolves one template.
 */

/** Discord shows nothing for a field without a name; a zero-width space stands in. */
const BLANK = "\u200b";

function link(url: string): string | undefined {
  return /^https:\/\/\S+$/.test(url) && url.length <= 2048 ? url : undefined;
}

export function buildEmbed(config: DiscordEmbedConfig, fill: (template: string, max: number) => string, now: Date): DiscordEmbed | null {
  const title = fill(config.title, DISCORD_LIMITS.embedTitle);
  const description = fill(config.description, DISCORD_LIMITS.embedDescription);
  const authorName = fill(config.authorName, 256);
  const footer = fill(config.footer, DISCORD_LIMITS.embedFooter);
  const filled = config.fields
    .slice(0, DISCORD_LIMITS.embedFields)
    .map((field) => ({ name: fill(field.name, DISCORD_LIMITS.embedFieldName), value: fill(field.value, DISCORD_LIMITS.embedFieldValue), inline: field.inline }))
    .filter((field) => field.name !== "" || field.value !== "")
    .map((field) => ({ name: field.name || BLANK, value: field.value || BLANK, inline: field.inline }));
  const url = link(fill(config.url, 2048));
  const authorIcon = link(fill(config.authorIconUrl, 2048));
  const thumbnail = link(fill(config.thumbnailUrl, 2048));
  const image = link(fill(config.imageUrl, 2048));

  // Discord refuses an embed over 6000 characters in all: the description gives way first, then the last fields.
  let room = DISCORD_LIMITS.embedTotalCharacters - title.length - authorName.length - footer.length;
  const fields = filled.filter((field) => {
    const size = field.name.length + field.value.length;
    if (size > room) return false;
    room -= size;
    return true;
  });
  const body = cutText(description, room);

  const embed: DiscordEmbed = {
    ...(title ? { title } : {}),
    ...(title && url ? { url } : {}),
    ...(body ? { description: body } : {}),
    color: Number.parseInt(config.color.slice(1), 16),
    ...(authorName ? { author: { name: authorName, ...(authorIcon ? { icon_url: authorIcon } : {}) } } : {}),
    ...(thumbnail ? { thumbnail: { url: thumbnail } } : {}),
    ...(image ? { image: { url: image } } : {}),
    ...(fields.length ? { fields } : {}),
    ...(footer ? { footer: { text: footer } } : {}),
    ...(config.timestamp ? { timestamp: now.toISOString() } : {}),
  };
  const visible = embed.title || embed.description || embed.author || embed.thumbnail || embed.image || embed.fields || embed.footer;
  return visible ? embed : null;
}
