"use client";

import { Suspense } from "react";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useServerOptions } from "@/components/discord/parts/server-options";
import { ROLE_FROM_TWITCH, roleButtons } from "@/lib/discord/messages/design";
import { DesignBuilder, type DesignBuilderProps } from "./design-builder";

interface DesignFieldProps extends Omit<DesignBuilderProps, "buttonChoices" | "presets" | "maxElements"> {
  /** The button names their workflows listen to. */
  workflowButtons: readonly string[];
  /** Roles the bot gives for something on Twitch, which a button can't. */
  twitchRoleIds: readonly string[];
}

function WithRoles({ workflowButtons, twitchRoleIds, ...builder }: DesignFieldProps) {
  const answer = useServerOptions();
  const used = roleButtons(builder.value);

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
      : used.flatMap(({ label, roleId }) => {
          const role = answer.roles.find(({ value }) => value === roleId);
          const problem = twitchRoleIds.includes(roleId) ? ROLE_FROM_TWITCH : role ? role.notGiven : "Its role was deleted in Discord. Pick another one.";
          return problem ? [`The button "${label}": ${problem}`] : [];
        });

  return (
    <>
      <DesignBuilder {...builder} buttonChoices={{ actions: [], roles, workflows }} />
      <ProblemList problems={[...new Set(problems)]} />
    </>
  );
}

/** The message as Discord shows it, changed by clicking on it. Waits for the server's roles, which its buttons can give. */
export function DesignField(props: DesignFieldProps) {
  return (
    <div className="space-y-3">
      <Suspense fallback={<DesignBuilder {...props} buttonChoices={{ actions: [], roles: [] }} disabled />}>
        <WithRoles {...props} />
      </Suspense>
    </div>
  );
}
