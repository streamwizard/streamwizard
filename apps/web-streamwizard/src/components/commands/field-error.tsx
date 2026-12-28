import type { ReactNode } from "react";

/** What is wrong with a field, under it. Nothing when all is well. */
export function FieldError({ id, children }: { id?: string; children: ReactNode }) {
  if (!children) return null;
  return (
    <p id={id} role="alert" className="text-destructive text-sm">
      {children}
    </p>
  );
}
