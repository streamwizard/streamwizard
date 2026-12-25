import type { SupabaseClient } from "@supabase/supabase-js";
import type { Database, Json } from "../../types/supabase";
import type { TicketCategoryInput, TicketCategoryRules, TicketFieldKind, TicketSelectOption } from "./config";

type DBClient = SupabaseClient<Database>;

export interface TicketFormFieldInput {
  /** Set for a field that already exists; new fields get an id from the database. */
  id?: string;
  kind: TicketFieldKind;
  label: string;
  placeholder: string;
  style: "short" | "paragraph";
  required: boolean;
  min_length: number | null;
  max_length: number | null;
  /** File fields only: how many files, within Discord's 10. */
  min_files: number | null;
  max_files: number | null;
  options: TicketSelectOption[];
}

type TicketCategoryValues = TicketCategoryInput & TicketCategoryRules & { opening_message: Json };

/** A new category needs a slug and a place in the list. One with an `id` never changes its slug. */
export type TicketCategorySave = { fields: readonly TicketFormFieldInput[] } & (
  | { id: string; values?: Partial<TicketCategoryValues> }
  | { id?: undefined; values: Partial<TicketCategoryValues> & { name: string; slug: string; position: number } }
);

/**
 * Whether a save was refused because a field with an id isn't in this form (any
 * more): somebody else changed the form in the meantime. Nothing was saved then.
 */
export function isTicketFormChangedError(error: unknown): boolean {
  return typeof error === "object" && error !== null && "message" in error && error.message === "discord ticket form changed";
}

/**
 * Saves a category and its whole form in one go, and gives its id. Null: this
 * server has no such category (any more). Of two saves at the same moment the
 * second waits for the first, so a form never ends up with questions of both.
 *
 * `fields` replaces the form, in that order. Fields that keep their id are
 * updated in place, so answers on old tickets stay linked to them; fields left
 * out are deleted (their answers keep the label snapshot).
 *
 * One category too many throws isTicketSubjectLimitError.
 */
export async function saveTicketCategory(client: DBClient, guildId: string, category: TicketCategorySave): Promise<string | null> {
  const { data, error } = await client.rpc("save_discord_ticket_category", {
    p_guild_id: guildId,
    p_category_id: category.id,
    p_values: category.values ?? {},
    p_fields: category.fields.map((field, position) => ({ ...field, options: field.options.map((option) => ({ ...option })), position })),
  });
  if (error) throw error;
  return data;
}
