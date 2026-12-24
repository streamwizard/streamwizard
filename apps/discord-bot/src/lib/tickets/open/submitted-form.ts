import type { ModalSubmitInteraction } from "discord.js";
import type { TicketCategory } from "@repo/supabase/queries/tickets/config";
import { categoryFields, type TicketConfig } from "@/lib/tickets/config";
import { FIELD_IDS } from "@/lib/tickets/ids";
import type { FormReader } from "@/lib/tickets/open/form";

/** Reads a submitted modal by field id. A field the modal never had reads as null. */
export function modalReader(interaction: ModalSubmitInteraction): FormReader {
  const has = (id: string) => interaction.fields.fields.has(id);
  return {
    text: (id) => (has(id) ? interaction.fields.getTextInputValue(id) : null),
    select: (id) => (has(id) ? (interaction.fields.getStringSelectValues(id)[0] ?? "") : null),
    files: (id) =>
      has(id)
        ? [...(interaction.fields.getUploadedFiles(id)?.values() ?? [])].map((file) => ({
            name: file.name,
            url: file.url,
            size: file.size,
            contentType: file.contentType,
          }))
        : null,
  };
}

/**
 * A form opened before forms were configurable asks under fixed ids instead of
 * field ids. It is read by kind, so a member mid-form during that deploy still
 * gets their ticket.
 */
export function legacyReader(interaction: ModalSubmitInteraction, config: TicketConfig, category: TicketCategory): FormReader {
  const byId = new Map(categoryFields(config, category).map((field) => [field.id, field.kind]));
  const legacyId = (id: string) => {
    const kind = byId.get(id);
    return kind === "subject" || kind === "description" || kind === "product" ? FIELD_IDS[kind] : null;
  };
  const has = (id: string | null): id is string => id !== null && interaction.fields.fields.has(id);
  return {
    text: (id) => (has(legacyId(id)) ? interaction.fields.getTextInputValue(legacyId(id)!) : null),
    select: (id) => (has(legacyId(id)) ? (interaction.fields.getStringSelectValues(legacyId(id)!)[0] ?? "") : null),
    // Those forms predate uploads.
    files: () => null,
  };
}
