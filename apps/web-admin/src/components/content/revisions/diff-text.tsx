import { Fragment } from "react";
import type { DocMark } from "@repo/cms";
import { diffPlainText, type TextPart } from "@repo/cms/diff/text";
import type { ChangeNote } from "@repo/cms/diff/describe";
import { cn } from "@/lib/utils";

// Text with what came and went marked in it. Colour is never the only sign:
// removed text is struck through, added text is underlined, and both say so
// to a screen reader.

const REMOVED = "rounded-sm bg-destructive/15 line-through decoration-destructive decoration-1";
const ADDED = "rounded-sm bg-added/20 underline decoration-added decoration-2 underline-offset-2";
const FORMATTED = "border-b-2 border-dotted border-foreground/60";

/** A line break that came or went has nothing to colour, so it gets a sign. */
const showBreaks = (text: string) => text.replace(/\n/g, "↵\n");
const spoken = (text: string) => (/^\n+$/.test(text) ? "line break" : /^\s+$/.test(text) ? "space" : "");

/** The text the way its formatting shows it. */
function Formatted({ marks, children }: { marks: DocMark[]; children: React.ReactNode }) {
  return marks.reduce<React.ReactNode>((inside, mark) => {
    switch (mark.type) {
      case "bold":
        return <strong>{inside}</strong>;
      case "italic":
        return <em>{inside}</em>;
      case "strike":
        return <s>{inside}</s>;
      case "code":
        return <code className="rounded-sm bg-muted px-1 text-[0.9em]">{inside}</code>;
      case "link":
        return <span className="underline decoration-dotted underline-offset-4">{inside}</span>;
      default:
        return inside;
    }
  }, children);
}

function linkOf(marks: DocMark[]): string | null {
  const href = marks.find((mark) => mark.type === "link")?.attrs?.href;
  return typeof href === "string" ? href : null;
}

export function Removed({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <del className={cn(REMOVED, className)}>
      <span className="sr-only">removed: </span>
      {children}
    </del>
  );
}

export function Added({ children, className }: { children: React.ReactNode; className?: string }) {
  return (
    <ins className={cn(ADDED, className)}>
      <span className="sr-only">added: </span>
      {children}
    </ins>
  );
}

export function DiffText({ parts }: { parts: TextPart[] }) {
  return parts.map((part, index) => {
    if (part.kind === "same")
      return (
        <Formatted key={index} marks={part.marks}>
          <Fragment>{part.text}</Fragment>
        </Formatted>
      );
    if (part.kind === "format")
      return (
        <span key={index} className={FORMATTED}>
          <span className="sr-only">other formatting: </span>
          <Formatted marks={part.marks}>{part.text}</Formatted>
        </span>
      );
    const Mark = part.kind === "removed" ? Removed : Added;
    const link = linkOf(part.marks);
    return (
      <Mark key={index}>
        <span className="sr-only">{spoken(part.text)}</span>
        <Formatted marks={part.marks}>{showBreaks(part.text)}</Formatted>
        {link && <span className="break-all text-muted-foreground"> ({link})</span>}
      </Mark>
    );
  });
}

/** A value that was one thing and is now another. */
export function FromTo({ from, to }: { from: string; to: string }) {
  return (
    <span className="break-words">
      {from ? <Removed>{from}</Removed> : <span className="text-muted-foreground">nothing</span>}
      <span aria-hidden> → </span>
      {to ? <Added>{to}</Added> : <span className="text-muted-foreground">nothing</span>}
    </span>
  );
}

/** "Moved up 3 places", "Alt text: old → new". */
export function Note({ note }: { note: ChangeNote }) {
  if (note.from === undefined || note.to === undefined) return note.text;
  return (
    <>
      {note.text}:{" "}
      <span className="text-foreground">
        {note.prose && note.from && note.to ? (
          <DiffText parts={diffPlainText(note.from, note.to)} />
        ) : (
          <FromTo from={note.from} to={note.to} />
        )}
      </span>
    </>
  );
}
