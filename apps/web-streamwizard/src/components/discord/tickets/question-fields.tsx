"use client";

import { ArrowDown, ArrowUp, Plus, Trash2 } from "lucide-react";
import { Button, Checkbox, Input, Label, NativeSelect, NativeSelectOption, Textarea } from "@repo/ui";
import { TICKET_FIELD_LABEL_MAX, TICKET_FIELD_PLACEHOLDER_MAX, TICKET_FORM_MAX_FIELDS } from "@repo/supabase/queries/tickets/config";
import { QUESTION_TYPES } from "@/lib/discord/tickets/limits";
import { NEW_QUESTION, type QuestionDraft } from "@/lib/discord/tickets/subject-form";

interface QuestionFieldsProps {
  /** Starts the ids of the fields. */
  id: string;
  questions: readonly QuestionDraft[];
  onChange(questions: QuestionDraft[]): void;
  disabled: boolean;
}

/** What somebody answers before their ticket opens. */
export function QuestionFields({ id, questions, onChange, disabled }: QuestionFieldsProps) {
  const change = (index: number, patch: Partial<QuestionDraft>) => onChange(questions.map((question, at) => (at === index ? { ...question, ...patch } : question)));

  function move(from: number, to: number) {
    const next = [...questions];
    next.splice(to, 0, ...next.splice(from, 1));
    onChange(next);
  }

  return (
    <fieldset className="space-y-3" disabled={disabled}>
      <legend className="text-sm font-medium">Questions</legend>
      <p className="text-muted-foreground text-xs" data-record="true">
        {questions.length === 0 ? "Without questions the ticket opens right away." : "People answer these before their ticket opens."}
      </p>
      <ol className="space-y-3">
        {questions.map((question, index) => (
          <Question
            key={question.id ?? `new-${index}`}
            id={`${id}-question-${index}`}
            number={index + 1}
            question={question}
            onChange={(patch) => change(index, patch)}
            onRemove={() => onChange(questions.filter((_, at) => at !== index))}
            onUp={index > 0 ? () => move(index, index - 1) : undefined}
            onDown={index < questions.length - 1 ? () => move(index, index + 1) : undefined}
          />
        ))}
      </ol>
      {questions.length < TICKET_FORM_MAX_FIELDS ? (
        <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={() => onChange([...questions, NEW_QUESTION])}>
          <Plus aria-hidden />
          Add a question
        </Button>
      ) : (
        <p className="text-muted-foreground text-xs">Discord shows {TICKET_FORM_MAX_FIELDS} questions at most.</p>
      )}
    </fieldset>
  );
}

interface QuestionProps {
  id: string;
  number: number;
  question: QuestionDraft;
  onChange(patch: Partial<QuestionDraft>): void;
  onRemove(): void;
  /** Left out: it can't go further that way. */
  onUp?: () => void;
  onDown?: () => void;
}

function Question({ id, number, question, onChange, onRemove, onUp, onDown }: QuestionProps) {
  return (
    <li className="space-y-3 rounded-lg border p-3">
      <div className="grid gap-3 sm:grid-cols-[1fr_12rem]">
        <div className="space-y-2">
          <Label htmlFor={`${id}-label`}>Question {number}</Label>
          <Input id={`${id}-label`} value={question.label} maxLength={TICKET_FIELD_LABEL_MAX} onChange={(event) => onChange({ label: event.target.value })} />
        </div>
        <div className="space-y-2">
          <Label htmlFor={`${id}-type`}>Answer</Label>
          <NativeSelect
            id={`${id}-type`}
            className="w-full"
            value={question.type}
            // Answers people gave belong to it. For another kind there is a new question.
            disabled={question.id !== undefined}
            onChange={(event) => onChange({ type: QUESTION_TYPES.find(({ value }) => value === event.target.value)?.value ?? "short" })}
          >
            {QUESTION_TYPES.map(({ value, label }) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
      </div>
      {question.type === "list" && (
        <div className="space-y-2">
          <Label htmlFor={`${id}-choices`}>Choices, each on its own line</Label>
          <Textarea id={`${id}-choices`} rows={4} value={question.choices} onChange={(event) => onChange({ choices: event.target.value })} />
        </div>
      )}
      <div className="space-y-2">
        <Label htmlFor={`${id}-hint`}>Hint</Label>
        <Input id={`${id}-hint`} value={question.hint} maxLength={TICKET_FIELD_PLACEHOLDER_MAX} placeholder="Leave it empty if the question says enough" onChange={(event) => onChange({ hint: event.target.value })} />
      </div>
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Label className="flex min-h-11 items-center gap-3 font-normal md:min-h-8">
          <Checkbox checked={question.required} onCheckedChange={(on) => onChange({ required: on === true })} />
          They have to answer it
        </Label>
        <div className="flex gap-1">
          <Button type="button" variant="ghost" size="icon" className="size-11 md:size-8" disabled={!onUp} aria-label={`Move question ${number} up`} onClick={onUp}>
            <ArrowUp aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="size-11 md:size-8" disabled={!onDown} aria-label={`Move question ${number} down`} onClick={onDown}>
            <ArrowDown aria-hidden />
          </Button>
          <Button type="button" variant="ghost" size="icon" className="size-11 md:size-8" aria-label={`Remove question ${number}`} onClick={onRemove}>
            <Trash2 aria-hidden />
          </Button>
        </div>
      </div>
    </li>
  );
}
