"use client";

import { createContext, type ReactNode, Suspense, use } from "react";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useServerOptions } from "@/components/discord/parts/server-options";
import type { RolesNow } from "@/lib/discord/tickets/role-warnings";

const Members = createContext<Promise<RolesNow["members"]> | null>(null);

/** Gives the warnings inside it what loadRoleMembers() asks Discord for. */
export function RoleMembersProvider({ members, children }: { members: Promise<RolesNow["members"]>; children: ReactNode }) {
  return <Members value={members}>{children}</Members>;
}

interface RoleWarningsProps {
  /** One of lib/discord/tickets/role-warnings.ts, with what is picked. */
  find(now: RolesNow): string[];
}

function Warnings({ find }: RoleWarningsProps) {
  const answer = useServerOptions();
  const asked = use(Members);
  const members = asked ? use(asked) : null;
  // Without an answer nobody knows, so nothing is called wrong.
  if (answer.status === "unread") return null;
  return <ProblemList problems={[...new Set(find({ roles: answer.roles, members }))]} />;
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
