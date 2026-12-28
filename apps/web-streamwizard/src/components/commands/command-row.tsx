"use client";

import { Button, Switch } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import { answerOf, needsLinkFor, type StartedWorkflow } from "@repo/commands/schema";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { Link2 } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useMemo, useOptimistic } from "react";
import { FaDiscord, FaTwitch } from "react-icons/fa";
import { toast } from "sonner";
import { deleteCommand, switchCommand } from "@/actions/commands/commands";
import { ValueText } from "@/components/shared/fields/value-pill";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import { offeredValues, whoText } from "@/lib/commands/describe";
import { worksAsIs } from "@/lib/commands/draft";
import type { CommandItem } from "@/server/commands/load";
import type { WorkflowCommand } from "@/server/commands/names";

function Row({ title, text, details, children }: { title: ReactNode; text: ReactNode; details?: ReactNode; children?: ReactNode }) {
  return (
    <li className="flex flex-wrap items-center gap-x-4 gap-y-3 p-4">
      <div className="min-w-48 flex-1 space-y-0.5">
        <h3 className="flex items-center gap-2 text-sm font-medium [overflow-wrap:anywhere]">{title}</h3>
        <p className="text-muted-foreground line-clamp-2 text-sm [overflow-wrap:anywhere]">{text}</p>
        {details}
      </div>
      {children && <div className="flex w-full items-center justify-end gap-2 sm:w-auto">{children}</div>}
    </li>
  );
}

function Platforms({ twitch, discord }: { twitch: boolean; discord: boolean }) {
  return (
    <span className="flex items-center gap-1.5">
      {twitch && <FaTwitch className="size-3.5" role="img" aria-label="Twitch" />}
      {discord && <FaDiscord className="size-3.5" role="img" aria-label="Discord" />}
    </span>
  );
}

const NO_SLASH = {
  reserved: "In Discord only with !, because the bot has its own command with this name",
  workflow: "In Discord only with !, because a workflow has the / with this name",
  full: "In Discord only with !",
} as const;

/** What a command that starts a workflow does, or why it does nothing now. */
function StartsText({ workflow, workflowId }: { workflow: StartedWorkflow | null; workflowId: string | null }) {
  if (!workflow || !workflowId) return "The workflow it started is deleted. Pick another one.";
  const link = (
    <Link href={`/dashboard/workflows/${workflowId}`} className="hover:text-foreground underline underline-offset-4">
      {workflow.name}
    </Link>
  );
  if (workflow.state === "on") return <>Starts your workflow {link}</>;
  if (workflow.state === "off") return <>Does nothing yet, because your workflow {link} is off</>;
  return <>Something else starts your workflow {link} now. Pick another one.</>;
}

type CommandRowProps = {
  item: CommandItem;
  hasDiscord: boolean;
  values: KnownValues;
  /** `turnOn`: the switch was pressed, but it first needs an answer. */
  onEdit(turnOn: boolean): void;
};

export function CommandRow({ item: { id, command, workflow, noSlash }, hasDiscord, values, onEdit }: CommandRowProps) {
  const [on, setOn] = useOptimistic(command.enabled);
  const [, startTransition] = useActionTransition();
  const labels = useMemo(() => new Map(offeredValues(command.builtin, values).map(({ path, label }) => [path, label])), [command.builtin, values]);
  const builtin = builtinOf(command.builtin);
  const name = `!${command.names[0]}`;
  const inDiscord = hasDiscord && command.onDiscord;
  const reasons = inDiscord ? needsLinkFor(command) : [];

  const toggle = (next: boolean) => {
    if (next && (!worksAsIs(command) || (command.startsWorkflow && workflow?.state === "other_trigger"))) return onEdit(true);
    startTransition(async () => {
      setOn(next);
      const input = id ? { id, enabled: next } : { builtin: command.builtin ?? "", enabled: true as const };
      const { error } = await switchCommand(input);
      if (error) toast.error(error, { duration: 10_000 });
    });
  };
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteCommand(id ?? "");
      if (error) toast.error(error);
      else toast.success(builtin ? `${name} is back to how it was` : `${name} deleted`);
    });

  return (
    <Row
      title={
        <>
          {name}
          {reasons.length > 0 && <Link2 className="text-muted-foreground size-4 shrink-0" role="img" aria-label="In Discord for people who connected Twitch" />}
        </>
      }
      text={command.startsWorkflow ? <StartsText workflow={workflow} workflowId={command.workflowId} /> : builtin && command.answer === null ? builtin.description : <ValueText text={answerOf(command)} labels={labels} />}
      details={
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          {hasDiscord && <Platforms twitch={command.onTwitch} discord={command.onDiscord} />}
          <span>{whoText(command, hasDiscord)}</span>
          {command.names.length > 1 && <span>· Also {command.names.slice(1).map((other) => `!${other}`).join(" ")}</span>}
          {inDiscord && noSlash && <span>· {NO_SLASH[noSlash]}</span>}
        </div>
      }
    >
      <span className="text-muted-foreground hidden w-7 text-right text-sm sm:block" aria-hidden>
        {on ? "On" : "Off"}
      </span>
      <Switch checked={on} onCheckedChange={toggle} aria-label={`${name}, on or off`} className="relative mr-2 after:absolute after:-inset-x-1.5 after:-inset-y-3.5" />
      <RowMenu
        name={name}
        onEdit={() => onEdit(false)}
        remove={
          id === null
            ? undefined
            : builtin
              ? { label: "Start over", title: `Start over with ${name}?`, text: "It goes off, and what you changed is gone. You can't undo this.", onConfirm: remove }
              : { label: "Delete", title: `Delete ${name}?`, text: "It stops working in chat. You can't undo this.", onConfirm: remove }
        }
      />
    </Row>
  );
}

/** A workflow that starts with a command, so all commands are in one list. */
export function WorkflowRow({ workflowId, workflowName, name, platform }: WorkflowCommand) {
  return (
    <Row
      title={platform === "discord" ? `/${name}` : `!${name}`}
      text={`Starts your workflow "${workflowName}"`}
      details={
        <div className="text-muted-foreground text-xs">
          <Platforms twitch={platform === "twitch"} discord={platform === "discord"} />
        </div>
      }
    >
      <Button asChild variant="outline" size="sm" className="h-11 md:h-8">
        <Link href={`/dashboard/workflows/${workflowId}`}>Open workflow</Link>
      </Button>
    </Row>
  );
}

/** A command whose settings can't be read any more. */
export function BrokenRow({ id, name }: { id: string; name: string }) {
  const [, startTransition] = useActionTransition();
  const remove = () =>
    startTransition(async () => {
      const { error } = await deleteCommand(id);
      if (error) toast.error(error);
    });
  return (
    <Row title={`!${name}`} text="Something in this command doesn't work any more, so the bot skips it. Delete it and make it again.">
      <RowMenu name={`!${name}`} remove={{ label: "Delete", title: `Delete !${name}?`, text: "You can't undo this.", onConfirm: remove }} />
    </Row>
  );
}
