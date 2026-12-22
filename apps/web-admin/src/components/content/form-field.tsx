import { Label } from "@repo/ui/components/ui/label";

/** Marks a field as wrong, and points screen readers at the hint and error FormField puts under it. */
export function fieldState(id: string, invalid: boolean) {
  return { "aria-invalid": invalid || undefined, "aria-describedby": `${id}-hint ${id}-error` };
}

export function FormField({
  label,
  htmlFor,
  hint,
  error,
  children,
}: {
  label: string;
  htmlFor?: string;
  hint?: React.ReactNode;
  error?: string | null;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-1.5">
      <Label htmlFor={htmlFor}>{label}</Label>
      {children}
      {error && (
        <p id={htmlFor && `${htmlFor}-error`} className="text-xs text-destructive">
          {error}
        </p>
      )}
      {hint && (
        <p id={htmlFor && `${htmlFor}-hint`} className="text-xs text-muted-foreground">
          {hint}
        </p>
      )}
    </div>
  );
}
