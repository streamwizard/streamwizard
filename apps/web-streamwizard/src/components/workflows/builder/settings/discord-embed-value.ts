import { type DiscordEmbedConfig, DiscordEmbedFieldSchema, DiscordEmbedSchema } from "@repo/workflows/catalog/discord";

type EmbedText = Exclude<keyof DiscordEmbedConfig, "color" | "timestamp" | "fields">;

function asText(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function asObject(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

/**
 * The stored embed for the form, with every text exactly as typed: spaces at
 * the end stay and a too long text stays too. The save trims and checks.
 */
export function readEmbed(value: unknown): DiscordEmbedConfig | null {
  if (value === null || value === undefined) return null;
  const raw = asObject(value);
  const color = DiscordEmbedSchema.shape.color.safeParse(raw.color);
  return {
    title: asText(raw.title),
    url: asText(raw.url),
    description: asText(raw.description),
    color: color.success ? color.data : DiscordEmbedSchema.shape.color.parse(undefined),
    authorName: asText(raw.authorName),
    authorIconUrl: asText(raw.authorIconUrl),
    thumbnailUrl: asText(raw.thumbnailUrl),
    imageUrl: asText(raw.imageUrl),
    footer: asText(raw.footer),
    timestamp: raw.timestamp === true,
    fields: (Array.isArray(raw.fields) ? raw.fields : []).map(asObject).map((field) => ({
      name: asText(field.name),
      value: asText(field.value),
      inline: field.inline === true,
    })),
  };
}

function tooLong(schema: { maxLength: number | null }, text: string): string | null {
  const length = text.trim().length;
  if (schema.maxLength === null || length <= schema.maxLength) return null;
  return `Too long: ${length.toLocaleString("en")} characters. Keep it to ${schema.maxLength.toLocaleString("en")} or the workflow stays off.`;
}

/** What to tell the streamer when an embed's text is longer than the save takes, or null. */
export function embedTextIssue(key: EmbedText, text: string): string | null {
  return tooLong(DiscordEmbedSchema.shape[key].unwrap(), text);
}

/** The same for the name or value of a field in the embed. */
export function fieldTextIssue(key: "name" | "value", text: string): string | null {
  return tooLong(DiscordEmbedFieldSchema.shape[key].unwrap(), text);
}
