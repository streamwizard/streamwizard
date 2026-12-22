"use client";

import { useEffect, useRef, type FormEvent } from "react";
import { useRouter } from "next/navigation";

/**
 * A GET form for the ticket filters. Selects and date inputs apply themselves
 * on change; typing in a text field waits for Enter or the Apply button, so a
 * half-typed search doesn't reload the page under you. Submits navigate with
 * only the fields that hold a value, so URLs stay shareable. Without
 * JavaScript it degrades to a plain form submit.
 */
export function TicketFiltersForm({
  children,
  className,
  action = "/discord/tickets",
  values,
}: {
  children: React.ReactNode;
  className?: string;
  /** The list page the filters belong to; /users reuses this form. */
  action?: string;
  /**
   * What each field holds, "" for nothing. For a page that also changes its
   * filters with links: a field keeps what was typed or picked in it, so
   * without this the next submit would bring the old filters back.
   */
  values?: Record<string, string>;
}) {
  const router = useRouter();
  const formRef = useRef<HTMLFormElement>(null);

  const shown = JSON.stringify(values ?? {});
  useEffect(() => {
    for (const [name, value] of Object.entries(JSON.parse(shown) as Record<string, string>)) {
      const field = formRef.current?.elements.namedItem(name);
      if (field instanceof HTMLSelectElement || field instanceof HTMLInputElement) field.value = value;
    }
  }, [shown]);

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const form = event.currentTarget;
    const query = new URLSearchParams();
    for (const [key, value] of new FormData(form)) {
      if (typeof value === "string" && value.trim()) query.set(key, value.trim());
    }
    const search = query.toString();
    router.push(search ? `${form.getAttribute("action") ?? ""}?${search}` : form.getAttribute("action") ?? "");
  };

  const onChange = (event: FormEvent<HTMLFormElement>) => {
    const target = event.target;
    if (!(target instanceof HTMLSelectElement) && !(target instanceof HTMLInputElement && target.type === "date")) return;
    event.currentTarget.requestSubmit();
  };

  return (
    <form ref={formRef} method="get" action={action} onSubmit={onSubmit} onChange={onChange} className={className}>
      {children}
    </form>
  );
}
