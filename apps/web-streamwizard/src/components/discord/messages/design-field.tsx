"use client";

import { type ComponentProps, Suspense } from "react";
import { type BuiltMessage, parseBuiltMessage, type VariableDefinition } from "@repo/discord-message";
import { MessageBuilder } from "@repo/ui/message-builder";
import { DISCORD_BOT } from "@/components/discord/parts/components-preview";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { useServerOptions } from "@/components/discord/parts/server-options";
import { ROLE_FROM_TWITCH, roleButtons } from "@/lib/discord/messages/design";
import { MESSAGE_PARTS } from "@/lib/discord/messages/starting-points";

const NO_THEMES: [] = [];

interface DesignFieldProps {
  value: BuiltMessage;
  onChange(message: BuiltMessage): void;
  variables: VariableDefinition[];
  /** The button names their workflows listen to. */
  workflowButtons: readonly string[];
  /** Roles the bot gives for something on Twitch, which a button can't. */
  twitchRoleIds: readonly string[];
  disabled: boolean;
}

type Choices = ComponentProps<typeof MessageBuilder>["buttonChoices"];

function Builder({ value, onChange, variables, disabled, buttonChoices }: Omit<DesignFieldProps, "workflowButtons" | "twitchRoleIds"> & { buttonChoices: Choices }) {
  return (
    <MessageBuilder
      value={value}
      // In the order it is stored in, or a saved message still looks changed.
      onChange={(next) => onChange(parseBuiltMessage(next) ?? next)}
      presets={MESSAGE_PARTS}
      variables={variables}
      buttonChoices={buttonChoices}
      themes={NO_THEMES}
      themePanel={false}
      bot={DISCORD_BOT}
      disabled={disabled}
    />
  );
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
      <Builder {...builder} buttonChoices={{ actions: [], roles, workflows }} />
      <ProblemList problems={[...new Set(problems)]} />
    </>
  );
}

/** The message as Discord shows it, changed by clicking on it. Waits for the server's roles, which its buttons can give. */
export function DesignField(props: DesignFieldProps) {
  const { value, onChange, variables } = props;
  return (
    <div className="space-y-3">
      <Suspense fallback={<Builder value={value} onChange={onChange} variables={variables} buttonChoices={{ actions: [], roles: [] }} disabled />}>
        <WithRoles {...props} />
      </Suspense>
    </div>
  );
}
