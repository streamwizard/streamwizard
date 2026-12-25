"use client";

import { createContext, type ReactNode, Suspense, use } from "react";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useServerOptions } from "@/components/discord/parts/server-options";
import { givenRoleWarnings, type TeamOf } from "@/lib/discord/given-roles";

const Given = createContext<Promise<string[] | null> | null>(null);

/** Gives the warnings inside it what loadGivenRoleIds() found. */
export function GivenRolesProvider({ given, children }: { given: Promise<string[] | null>; children: ReactNode }) {
  return <Given value={given}>{children}</Given>;
}

interface GivenRoleWarningsProps {
  /** The roles that are picked now. */
  picked: readonly string[];
  /** The team they are picked for. */
  of: TeamOf;
}

function Warnings(props: GivenRoleWarningsProps) {
  const answer = useServerOptions();
  const loaded = use(Given);
  if (!loaded) throw new Error("A warning about given roles is outside <GivenRolesProvider>");
  const given = use(loaded);
  // Without an answer nobody knows, so nothing is said.
  if (answer.status === "unread" || given === null) return null;
  return <ProblemList problems={givenRoleWarnings(props, { roles: answer.roles, given })} />;
}

/** Under a picker of the roles of a team: says it when the bot gives one of them to people by itself. */
export function GivenRoleWarnings(props: GivenRoleWarningsProps) {
  return (
    <div role="status">
      <Suspense fallback={null}>
        <Warnings {...props} />
      </Suspense>
    </div>
  );
}
