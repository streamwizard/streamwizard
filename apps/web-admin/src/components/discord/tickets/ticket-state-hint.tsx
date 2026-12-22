"use client";

import { useHydrated } from "@/hooks/use-hydrated";
import type { TicketState } from "@/lib/discord/tickets/tickets";
import { formatLocalTime } from "@/lib/local-time";

interface TicketStateHintProps {
  state: TicketState;
  className?: string;
  children: React.ReactNode;
}

/** Where a ticket stands, with the reason on hover. Its time shows once the browser knows the reader's zone. */
export function TicketStateHint({ state, className, children }: TicketStateHintProps) {
  const hydrated = useHydrated();
  const when = hydrated && state.hintAt ? ` ${formatLocalTime(state.hintAt)}` : "";
  return (
    <span className={className} title={state.hint && `${state.hint}${when}`}>
      {children}
    </span>
  );
}
