import { DISCORD_LIMITS, ROW_SIZES, fieldCount, resizeFieldRow, type EmbedElement, type EmbedField, type RowSize } from "@repo/discord-message";

// Changes to a text block that both the message and the panel next to it make.

type Author = NonNullable<EmbedElement["author"]>;

/** Without a name and a picture there is no author. */
export function withAuthor(embed: EmbedElement, patch: Partial<Author>): Pick<EmbedElement, "author"> {
  const author = { name: "", ...embed.author, ...patch };
  return { author: author.name || author.picture ? author : undefined };
}

const newField = (): EmbedField => ({ id: crypto.randomUUID(), name: "", value: "", inline: false });

/** The empty texts of a new row. */
export const newRow = (size: RowSize): EmbedField[] => Array.from({ length: size }, newField);

export const resizeRow = (fields: readonly EmbedField[], id: string, size: RowSize) => resizeFieldRow(fields, id, size, newField);

/** How many texts there can be in the row of this one. */
export const sizesFor = (fields: readonly EmbedField[], id: string) => ROW_SIZES.filter((size) => fieldCount(resizeRow(fields, id, size)) <= DISCORD_LIMITS.embedFields);
