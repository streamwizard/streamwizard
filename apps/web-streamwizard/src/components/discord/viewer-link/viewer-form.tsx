"use client";

import type { ComponentProps, ReactNode } from "react";
import { Button } from "@repo/ui/components/ui/button";
import { useActionTransition } from "@/hooks/use-action-transition";

interface ViewerFormProps extends Pick<ComponentProps<typeof Button>, "variant"> {
  action: (form: FormData) => Promise<void>;
  /** The button that sends it. */
  submit: string;
  children?: ReactNode;
}

/** A form for a page that may not have its scripts yet: until then the browser sends it by itself. */
export function ViewerForm({ action, submit, variant, children }: ViewerFormProps) {
  const [pending, startTransition] = useActionTransition();
  return (
    <form
      action={action}
      className="space-y-6"
      onSubmit={(event) => {
        event.preventDefault();
        const form = new FormData(event.currentTarget);
        startTransition(() => action(form), "StreamWizard didn't answer. Check your connection and try again.");
      }}
    >
      {children}
      <Button type="submit" variant={variant} disabled={pending} className="h-auto min-h-11 w-full whitespace-normal wrap-anywhere">
        {submit}
      </Button>
    </form>
  );
}
