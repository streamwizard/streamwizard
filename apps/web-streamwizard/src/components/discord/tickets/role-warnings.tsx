"use client";

import { createContext, type ReactNode, Suspense, use } from "react";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useServerOptions } from "@/components/discord/parts/server-options";
import type { RoleFacts, RolesNow } from "@/lib/discord/tickets/role-warnings";

const Facts = createContext<Promise<RoleFacts> | null>(null);

/** Gives the warnings inside it what loadRoleFacts() asks Discord for. */
export function RoleFactsProvider({ facts, children }: { facts: Promise<RoleFacts>; children: ReactNode }) {
  return <Facts value={facts}>{children}</Facts>;
}

interface RoleWarningsProps {
  /** One of lib/discord/tickets/role-warnings.ts, with what is picked. */
  find(now: RolesNow): string[];
}

function Warnings({ find }: RoleWarningsProps) {
  const answer = useServerOptions();
  const facts = use(Facts);
  if (!facts) throw new Error("A warning about roles is outside <RoleFactsProvider>");
  const known = use(facts);
  // Without an answer nobody knows, so nothing is called wrong.
  if (answer.status === "unread") return null;
  return <ProblemList problems={[...new Set(find({ roles: answer.roles, ...known }))]} />;
}

/** Says it when roles are picked so that something can't work. */
export function RoleWarnings({ find }: RoleWarningsProps) {
  return (
    <div role="status">
      <Suspense fallback={null}>
        <Warnings find={find} />
      </Suspense>
    </div>
  );
}
