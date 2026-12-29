import type { FieldName } from "@repo/cms/draft/fields";
import { Label } from "@repo/ui/components/ui/label";
import { checkFieldMark } from "@/lib/cms/editor/dom-marks";

/** Marks a field as wrong, and points screen readers at the hint and error FormField puts under it. */
export function fieldState(id: string, invalid: boolean) {
  return { "aria-invalid": invalid || undefined, "aria-describedby": `${id}-hint ${id}-error` };
}

export function FieldError({ id, children }: { id?: string; children?: string | null }) {
  if (!children) return null;
  return (
    <p id={id && `${id}-error`} className="text-xs text-destructive">
      {children}
    </p>
  );
}

/** Calls back when focus goes somewhere else, but not into a list that one of its own buttons opened. */
function onBlurOf(onLeave: (() => void) | undefined) {
  return ({ currentTarget, relatedTarget }: React.FocusEvent<HTMLElement>) => {
    if (currentTarget.contains(relatedTarget) || currentTarget.querySelector('[aria-expanded="true"]')) return;
    onLeave?.();
  };
}

export function FormField({
  label,
  htmlFor,
  id = htmlFor,
  hint,
  error,
  field,
  onLeave,
  children,
}: {
  label: string;
  htmlFor?: string;
  /** What the ids of the hint and error start with, when no single control is the field. */
  id?: string;
  hint?: React.ReactNode;
  error?: string | null;
  /** Its name in a post's draft, so a publish check can go to it. */
  field?: FieldName;
  onLeave?: () => void;
  children: React.ReactNode;
}) {
  return (
    <div className="scroll-my-4 space-y-1.5" {...checkFieldMark(field)} onBlur={onBlurOf(onLeave)}>
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      <FieldError id={id}>{error}</FieldError>
      {hint && (
        <p id={id && `${id}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}
