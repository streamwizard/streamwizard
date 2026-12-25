import "server-only";

import {
  TICKET_FIELD_FILES_MAX,
  TICKET_FIELD_KINDS,
  TICKET_SUBJECT_MAX,
  type TicketFormField,
  ticketSelectOptions,
  type TicketSelectOption,
} from "@repo/supabase/queries/tickets/config";
import type { TicketFormFieldInput } from "@repo/supabase/queries/tickets/save-category";
import { ActionError } from "@/lib/action-error";
import type { QuestionType } from "@/lib/discord/tickets/limits";
import type { TicketQuestion } from "@/schemas/discord/tickets";

// The questions of a ticket as a streamer sees them, and as the bot reads
// them. The first short answer becomes the title of the ticket and the first
// long one its text, which is why the bot has kinds of its own for those two.

export const QUESTIONS_CHANGED = "These questions were changed in the meantime. Reload the page and try again.";

const SHORT_ANSWER_MAX = 200;
/** What fits in one field of a Discord message. */
const LONG_ANSWER_MAX = 1000;
const TICKET_TEXT_MAX = 2000;

function questionType({ kind, style }: Pick<TicketFormField, "kind" | "style">): QuestionType {
  if (kind === "select") return "list";
  if (kind === "file") return "files";
  return style === "paragraph" ? "long" : "short";
}

export const toQuestions = (fields: readonly TicketFormField[]): TicketQuestion[] =>
  fields
    .filter((field) => savedShape(field) !== null)
    .map((field) => ({
      id: field.id,
      type: questionType(field),
      label: field.label,
      hint: field.placeholder,
      required: field.required,
      choices: ticketSelectOptions(field).map(({ label }) => label),
    }));

/** A choice keeps the value it had, so a form somebody has open still works. */
function toOptions(choices: readonly string[], before: readonly TicketSelectOption[]): TicketSelectOption[] {
  const kept = new Map(before.map((option) => [option.label, option]));
  const taken = new Set(before.map(({ value }) => value));
  let next = 1;
  const newValue = () => {
    while (taken.has(`choice_${next}`)) next++;
    return `choice_${next++}`;
  };
  return choices.map((label) => kept.get(label) ?? { label, value: newValue() });
}

type FieldShape = Pick<TicketFormFieldInput, "kind" | "style" | "min_length" | "max_length" | "min_files" | "max_files">;

const ANY_LENGTH = { min_length: null, max_length: null, min_files: null, max_files: null } as const;

function newShape(type: QuestionType, has: ReadonlySet<string>): FieldShape {
  if (type === "list") return { ...ANY_LENGTH, kind: "select", style: "short" };
  if (type === "files") return { ...ANY_LENGTH, kind: "file", style: "short", max_files: TICKET_FIELD_FILES_MAX };
  if (type === "short") {
    return has.has("subject")
      ? { ...ANY_LENGTH, kind: "text", style: "short", max_length: SHORT_ANSWER_MAX }
      : { ...ANY_LENGTH, kind: "subject", style: "short", max_length: TICKET_SUBJECT_MAX };
  }
  return has.has("description")
    ? { ...ANY_LENGTH, kind: "text", style: "paragraph", max_length: LONG_ANSWER_MAX }
    : { ...ANY_LENGTH, kind: "description", style: "paragraph", max_length: TICKET_TEXT_MAX };
}

/** Null for a kind that streamers' servers don't have. */
function savedShape({ kind: saved, style, min_length, max_length, min_files, max_files }: TicketFormField): FieldShape | null {
  const kind = TICKET_FIELD_KINDS.find((known) => known === saved && known !== "product");
  return kind ? { kind, style: style === "paragraph" ? "paragraph" : "short", min_length, max_length, min_files, max_files } : null;
}

/** The rows to save. `saved`: the ones this subject has now. The type of a question can't change, because answers belong to it. */
export function toFormFields(questions: readonly TicketQuestion[], saved: readonly TicketFormField[]): TicketFormFieldInput[] {
  const kept = new Map(saved.map((field) => [field.id, field]));
  const has = new Set(questions.flatMap(({ id }) => (id ? (kept.get(id)?.kind ?? []) : [])));

  return questions.map(({ id, type, label, hint, required, choices }) => {
    const before = id === undefined ? undefined : kept.get(id);
    const shape = before ? savedShape(before) : newShape(type, has);
    if (!shape || (id !== undefined && (!before || questionType(before) !== type))) {
      throw new ActionError(QUESTIONS_CHANGED);
    }
    has.add(shape.kind);
    return {
      ...(before && { id: before.id }),
      ...shape,
      label,
      placeholder: hint,
      required,
      options: type === "list" ? toOptions(choices, before ? ticketSelectOptions(before) : []) : [],
    };
  });
}
