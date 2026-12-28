"use client";

import { Badge, Button } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import { answerOf, needsLink, type StartedWorkflow } from "@repo/commands/schema";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { Link2, MessageCircle, Zap } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { useMemo } from "react";
import { FaDiscord, FaTwitch } from "react-icons/fa";
import { toast } from "sonner";
import { deleteCommand } from "@/actions/commands/commands";
import { CommandMenu } from "@/components/shared/commands/command-menu";
import { ValueText } from "@/components/shared/fields/value-pill";
import { RowMenu } from "@/components/shared/row-menu";
import { useActionTransition } from "@/hooks/use-action-transition";
import { offeredValues, whoText } from "@/lib/commands/describe";
import type { CommandItem } from "@/server/commands/load";
import type { WorkflowCommand } from "@/server/commands/names";
import { CommandSwitch } from "./command-switch";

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

/** What a command is, with the icons of the choice in its window. */
function TypeBadge({ isWorkflow }: { isWorkflow: boolean }) {
  const Icon = isWorkflow ? Zap : MessageCircle;
  return (
    <Badge variant={isWorkflow ? "secondary" : "outline"} className="shrink-0">
      <Icon aria-hidden />
      {isWorkflow ? "Workflow" : "Message"}
    </Badge>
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

/** What a command that starts a workflow does, or why it can't. */
function StartsText({ workflow, workflowId }: { workflow: StartedWorkflow | null; workflowId: string | null }) {
  if (!workflow || !workflowId) return "The workflow it started is deleted. Pick another one.";
  const link = (
    <Link href={`/dashboard/workflows/${workflowId}`} className="hover:text-foreground underline underline-offset-4">
      {workflow.name}
    </Link>
  );
  if (workflow.state === "other_trigger") return <>Something else starts your workflow {link} now. Pick another one.</>;
  return <>Starts your workflow {link}</>;
}

type CommandRowProps = {
  item: CommandItem;
  hasDiscord: boolean;
  values: KnownValues;
  /** `turnOn`: the switch was pressed, but it first needs an answer. */
  onEdit(turnOn: boolean): void;
};

export function CommandRow({ item, hasDiscord, values, onEdit }: CommandRowProps) {
  const { command, workflow, noSlash, readyMade } = item;
  const labels = useMemo(() => new Map(offeredValues(command.builtin, values).map(({ path, label }) => [path, label])), [command.builtin, values]);
  const builtin = builtinOf(command.builtin);
  const name = `!${command.names[0]}`;
  const inDiscord = hasDiscord && command.onDiscord;
  const text = () => {
    // A ready-made one that lost what starts it says so, like any other.
    if (readyMade && workflow?.state !== "other_trigger") return readyMade.description;
    if (command.startsWorkflow) return <StartsText workflow={workflow} workflowId={command.workflowId} />;
    return builtin && command.answer === null ? builtin.description : <ValueText text={answerOf(command)} labels={labels} />;
  };

  return (
    <Row
      title={
        <>
          {name}
          <TypeBadge isWorkflow={command.startsWorkflow} />
          {inDiscord && needsLink(command) && <Link2 className="text-muted-foreground size-4 shrink-0" role="img" aria-label="In Discord for people who connected Twitch" />}
        </>
      }
      text={text()}
      details={
        <div className="text-muted-foreground flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs">
          {hasDiscord && <Platforms twitch={command.onTwitch} discord={command.onDiscord} />}
          <span>{whoText(command, hasDiscord)}</span>
          {command.names.length > 1 && <span>· Also {command.names.slice(1).map((other) => `!${other}`).join(" ")}</span>}
          {inDiscord && noSlash && <span>· {NO_SLASH[noSlash]}</span>}
        </div>
      }
    >
      <CommandSwitch item={item} onIncomplete={() => onEdit(true)} />
      <CommandMenu item={item} onEdit={() => onEdit(false)} />
    </Row>
  );
}

/** A workflow that starts with a command, so all commands are in one list. */
export function WorkflowRow({ workflowId, workflowName, name, platform }: WorkflowCommand) {
  return (
    <Row
      title={
        <>
          {platform === "discord" ? `/${name}` : `!${name}`}
          <TypeBadge isWorkflow />
        </>
      }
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
