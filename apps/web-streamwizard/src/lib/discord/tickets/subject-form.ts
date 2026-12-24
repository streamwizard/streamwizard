import { DEFAULT_CHANNEL_NAME_TEMPLATE } from "@repo/supabase/queries/tickets/config";
import type { TicketQuestion, TicketSubjectForm } from "@/schemas/discord/tickets";

// A subject the way its form holds it: the choices of a list are lines of text
// while somebody types them, and a number is what is typed so far.

export interface QuestionDraft extends Omit<TicketQuestion, "choices"> {
  choices: string;
}

export interface SubjectDraft extends Omit<TicketSubjectForm, "questions" | "maxOpenPerMember" | "maxOpenTogether"> {
  questions: QuestionDraft[];
  /** Empty: no limit. */
  maxOpenPerMember: string;
  maxOpenTogether: string;
}

export const toLimitDraft = (limit: number | null): string => limit?.toString() ?? "";
export const fromLimitDraft = (typed: string): number | null => (typed.trim() === "" ? null : Number(typed));

export const NEW_QUESTION: QuestionDraft = { type: "short", label: "", hint: "", required: true, choices: "" };

export const NEW_SUBJECT: SubjectDraft = {
  name: "",
  description: "",
  emoji: "",
  enabled: true,
  askRating: true,
  requiredRoleIds: [],
  waitSeconds: 0,
  maxOpenPerMember: "",
  maxOpenTogether: "",
  staffRoleIds: [],
  pingRoleIds: [],
  canTake: true,
  opening: "",
  discordCategoryId: null,
  channelName: DEFAULT_CHANNEL_NAME_TEMPLATE,
  slowModeSeconds: 0,
  questions: [
    { ...NEW_QUESTION, label: "What is it about?" },
    { ...NEW_QUESTION, type: "long", label: "Tell us more" },
  ],
};

export const toSubjectDraft = (saved: TicketSubjectForm): SubjectDraft => ({
  ...saved,
  maxOpenPerMember: toLimitDraft(saved.maxOpenPerMember),
  maxOpenTogether: toLimitDraft(saved.maxOpenTogether),
  questions: saved.questions.map((question) => ({ ...question, choices: question.choices.join("\n") })),
});

const linesOf = (text: string): string[] => text.split("\n").map((line) => line.trim()).filter(Boolean);

export const fromSubjectDraft = (draft: SubjectDraft): TicketSubjectForm => ({
  ...draft,
  maxOpenPerMember: fromLimitDraft(draft.maxOpenPerMember),
  maxOpenTogether: fromLimitDraft(draft.maxOpenTogether),
  questions: draft.questions.map((question) => ({ ...question, choices: question.type === "list" ? linesOf(question.choices) : [] })),
});
