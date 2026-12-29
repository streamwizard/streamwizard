import { useId, useRef } from "react";
import { LIMITS, type ContentType } from "@/lib/cms/draft";
import { checkFieldMark } from "@/lib/cms/editor/dom-marks";
import { FieldError, FormField, fieldState } from "../form-field";
import { useFields } from "./checks/field-checks";
import { Counter, TooLong } from "./counter";
import { Textarea } from "./lockable";

const PLACEHOLDERS: Record<ContentType, string> = {
  blog: "Title",
  guide: "How to …",
  challenge: "Minecraft, but …",
};

/** The title and the summary, above the text. */
export function TitleFields({
  type,
  title,
  summary,
  onTitle,
  onSummary,
}: {
  type: ContentType;
  title: string;
  summary: string;
  onTitle: (title: string) => void;
  onSummary: (summary: string) => void;
}) {
  const uid = useId();
  const field = useFields();
  const summaryField = useRef<HTMLTextAreaElement>(null);
  const { label, error, onLeave } = field("title");
  return (
    <>
      <div className="space-y-1.5" {...checkFieldMark("title")} onBlur={onLeave}>
        <Textarea
          value={title}
          {...fieldState(`${uid}-title`, title.length > LIMITS.title || error !== null)}
          rows={1}
          // A title is one line on the site: Enter moves on to the summary.
          onChange={(event) => onTitle(event.target.value.replace(/\s*\n\s*/g, " "))}
          onKeyDown={(event) => {
            if (event.key === "Enter") {
              event.preventDefault();
              summaryField.current?.focus();
            }
          }}
          placeholder={PLACEHOLDERS[type]}
          aria-label={label}
          className="min-h-0 resize-none rounded-none border-0 border-b border-transparent bg-transparent px-0 py-1 text-2xl leading-tight font-semibold tracking-tight shadow-none focus-visible:border-ring focus-visible:ring-0 md:text-3xl dark:bg-transparent"
        />
        <FieldError id={`${uid}-title`}>{error}</FieldError>
        <TooLong id={`${uid}-title`} value={title} max={LIMITS.title} />
      </div>
      <FormField
        {...field("summary")}
        htmlFor={`${uid}-summary`}
        hint={
          <>
            The short, direct answer at the top of the page. AI assistants and search snippets quote it.{" "}
            <Counter value={summary} max={LIMITS.summary} />
          </>
        }
      >
        <Textarea
          ref={summaryField}
          id={`${uid}-summary`}
          value={summary}
          {...fieldState(`${uid}-summary`, summary.length > LIMITS.summary)}
          rows={2}
          onChange={(event) => onSummary(event.target.value)}
        />
      </FormField>
    </>
  );
}
