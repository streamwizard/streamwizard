"use client";

import { getStep } from "@repo/workflows/catalog/registry";
import { variablesBefore, type WorkflowVariable } from "@repo/workflows/definition/variables";
import { type ReactNode, Suspense, use, useMemo } from "react";
import type { DiscordServerChoices } from "@/lib/workflows/discord-choices";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { DiscordServerHint } from "../discord-server-hint";
import { type DiscordPickInput, pickOptions, savedPick, unreadServers } from "@/lib/workflows/discord-pick";
import { OptionPicker, type PickerOption } from "@/components/shared/fields/option-picker";
import { singleValuePath, valueToken } from "@/components/shared/fields/template-segments";

/** The marker on an output that says which Discord field its value fits. */
type ValueMarker = "discordChannel" | "discordPerson" | "discordMessage" | "discordPoll";

interface DiscordFieldProps {
  id: string;
  value: string;
  placeholder?: string;
  /** The panel already says what's wrong with it. */
  hasIssue: boolean;
  onChange(value: string): void;
}

const FROM_WORKFLOW = "From this workflow";
/** A stored value that no step before this one gives. */
export const LOST_VALUE = "Not a value from this workflow, pick again";

/** The values this step can use that fit the field, as options. The step they come from is named beside them. */
export function useWorkflowValues(marker: ValueMarker): PickerOption[] {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  return useMemo(() => {
    const name = (variable: WorkflowVariable) => {
      const marked = variable[marker];
      return typeof marked === "string" ? marked : variable.label;
    };
    return (selectedId ? variablesBefore(definition, selectedId) : [])
      .filter((variable) => variable[marker])
      .map((variable) => ({
        value: valueToken(variable.path),
        label: name(variable),
        detail: variable.path.startsWith("steps.") ? variable.source : undefined,
        group: FROM_WORKFLOW,
      }));
  }, [definition, selectedId, marker]);
}

/** A stored value the way the options write it: "{{event.member.id}}" and "{{ event.member.id }}" are the same. */
export function asOption(stored: string): string {
  const path = singleValuePath(stored);
  return path ? valueToken(path) : stored;
}

/** What no server picked means for the selected step. */
function useNoServerLabel(): string {
  const isTrigger = useWorkflowBuilderStore((s) => getStep(s.definition.nodes.find((n) => n.id === s.selectedId)?.type ?? "")?.kind === "trigger");
  const startsInDiscord = useWorkflowBuilderStore((s) => s.definition.nodes.map((n) => getStep(n.type)).some((step) => step?.kind === "trigger" && step.provider === "discord"));
  if (isTrigger) return "All my servers";
  return startsInDiscord ? "The server that starts it" : "Pick a server";
}

export function Notice({ children, wrong = false }: { children: ReactNode; wrong?: boolean }) {
  return (
    <p className={wrong ? "text-xs text-red-600" : "text-muted-foreground text-xs"} data-record="true">
      {children}
    </p>
  );
}

/** Which of the streamer's servers. */
export function DiscordServerField({ id, value, hasIssue, onChange }: DiscordFieldProps) {
  const { servers } = useBuilderOptions().discord;
  const none = useNoServerLabel();
  const known = servers?.some((server) => server.id === value) ?? false;
  const gone = value !== "" && !known;
  return (
    <div className="space-y-2">
      <OptionPicker
        id={id}
        value={value}
        placeholder={servers === null ? "Your saved server" : "Server not found"}
        options={[{ value: "", label: none }, ...(servers ?? []).map((server) => ({ value: server.id, label: server.name }))]}
        onChange={onChange}
      />
      {servers === null && <Notice>Couldn&apos;t load your Discord servers. Reload the page in a minute. What you picked is still set.</Notice>}
      {gone && servers !== null && !hasIssue && (
        <Notice wrong>The bot isn&apos;t in this server any more, or it isn&apos;t on your account. It stays set until you pick another one.</Notice>
      )}
    </div>
  );
}

/** Reads the lists Discord is asked for while the page is already there. Draws the field without them when there is no server. */
export function WithLists({ children }: { children(servers: DiscordServerChoices[]): ReactNode }) {
  return children(use(useBuilderOptions().discord.choices));
}

type ListFieldProps = DiscordFieldProps & Pick<DiscordPickInput, "kind" | "assignable"> & {
  /** Options that aren't from a list of Discord: nobody, a value of the workflow. */
  extra?: PickerOption[];
};

function ListPicker({ id, value, placeholder, hasIssue, onChange, kind, assignable, extra = [], servers }: ListFieldProps & { servers: DiscordServerChoices[] }) {
  const input: DiscordPickInput = { kind, servers, assignable };
  const stored = asOption(value);
  const isExtra = extra.some((option) => option.value === stored);
  const lostValue = !isExtra && singleValuePath(stored) !== null;
  const saved = savedPick(isExtra || lostValue ? "" : stored, input);
  const options = pickOptions(input);
  const noForum = kind === "forum" && options.length === 0 && servers.every((server) => server.problem === null);
  return (
    <div className="space-y-2">
      <OptionPicker
        id={id}
        value={stored}
        options={[...extra, ...options]}
        placeholder={lostValue ? LOST_VALUE : (saved.label ?? placeholder ?? `Pick a ${kind}`)}
        onChange={onChange}
      />
      {saved.notice && !hasIssue && <Notice wrong={saved.wrong}>{saved.notice}</Notice>}
      {noForum && <Notice>The bot sees no forum channel in your server. Make one in Discord, or give the bot View Channels in the one you have.</Notice>}
      {unreadServers(input).map((problem) => (
        <Notice key={problem}>{problem}</Notice>
      ))}
    </div>
  );
}

/** A channel, a forum, a voice channel or a role from the streamer's own servers. */
export function DiscordListField(props: ListFieldProps) {
  const { plan, discord } = useBuilderOptions();
  const { id, value, placeholder, onChange, kind, extra = [] } = props;
  // Before the lists are there, and without any server: what is picked still shows.
  const without = (text: ReactNode) => (
    <div className="space-y-2">
      <OptionPicker id={id} value={asOption(value)} options={extra} placeholder={value ? `Your saved ${kind}` : (placeholder ?? `Pick a ${kind}`)} onChange={onChange} />
      {text}
    </div>
  );
  if (discord.servers === null) return without(<Notice>Couldn&apos;t load your Discord servers. Reload the page in a minute. What you picked is still set.</Notice>);
  if (discord.servers.length === 0) {
    return without(
      plan.products.includes("discord_bot") ? <DiscordServerHint /> : <Notice>{`Your ${kind}s show here once the Discord bot is in your server. The bot is invite only for now.`}</Notice>,
    );
  }
  return (
    <Suspense fallback={without(<Notice>{`Asking Discord for your ${kind}s…`}</Notice>)}>
      <WithLists>{(servers) => <ListPicker {...props} servers={servers} />}</WithLists>
    </Suspense>
  );
}

/** Shows a setting only while the picked channel is an announcement channel: other channels have no followers. */
export function ForAnnouncementChannel({ channelId, children }: { channelId: unknown; children: ReactNode }) {
  return (
    <Suspense fallback={null}>
      <WithLists>{(servers) => servers.some(({ channels }) => channels.some(({ id, isAnnouncement }) => isAnnouncement && id === channelId)) && children}</WithLists>
    </Suspense>
  );
}

/** A channel, or the channel or thread a value of this workflow is about. */
export function DiscordChannelField(props: DiscordFieldProps) {
  return <DiscordListField {...props} kind="channel" extra={useWorkflowValues("discordChannel")} />;
}
