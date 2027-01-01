"use client";

import { Suspense } from "react";
import { pickableRoles } from "@repo/discord-message";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useServerOptions } from "@/components/discord/parts/server-options";
import { pickableRoleProblem, ROLE_FROM_TWITCH } from "@/lib/discord/messages/design";
import { DesignBuilder, type DesignBuilderProps } from "./design-builder";

interface DesignFieldProps extends Omit<DesignBuilderProps, "buttonChoices" | "presets" | "maxElements"> {
  /** The button names their workflows listen to. */
  workflowButtons: readonly string[];
  /** Roles the bot gives for something on Twitch, which people can't pick themselves. */
  twitchRoleIds: readonly string[];
}

function WithRoles({ workflowButtons, twitchRoleIds, ...builder }: DesignFieldProps) {
  const answer = useServerOptions();
  const used = pickableRoles(builder.value);

  const roles =
    answer.status === "ready"
      ? answer.roles.filter(({ value, notGiven }) => notGiven === null && !twitchRoleIds.includes(value)).map(({ value, label }) => ({ id: value, name: label }))
      : // Nobody knows its name now, and it isn't gone.
        [...new Set(used.map(({ roleId }) => roleId))].map((id) => ({ id, name: "Your saved role" }));
  // Only offered to somebody with a workflow that starts on a button.
  const workflows = workflowButtons.length > 0 ? workflowButtons : undefined;

  const problems =
    answer.status === "unread"
      ? used.length > 0
        ? [answer.text]
        : []
      : used.flatMap((picked) => {
          const { roleId } = picked;
          const role = answer.roles.find(({ value }) => value === roleId);
          const problem = twitchRoleIds.includes(roleId) ? ROLE_FROM_TWITCH : role ? role.notGiven : "Its role was deleted in Discord. Pick another one.";
          return problem ? [pickableRoleProblem(picked, problem)] : [];
        });

  return (
    <>
      <DesignBuilder {...builder} buttonChoices={{ actions: [], roles, workflows, birthdays: true }} />
      <ProblemList problems={[...new Set(problems)]} />
    </>
  );
}

/** The message as Discord shows it, changed by clicking on it. Waits for the server's roles, which it can give. */
export function DesignField(props: DesignFieldProps) {
  return (
    <div className="space-y-3">
      <Suspense fallback={<DesignBuilder {...props} buttonChoices={{ actions: [], roles: [], birthdays: true }} disabled />}>
        <WithRoles {...props} />
      </Suspense>
    </div>
  );
}
