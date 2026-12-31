"use client";

import { Input } from "@repo/ui";
import { readPing } from "@repo/workflows/catalog/discord-fields";
import { isSnowflake } from "@repo/schemas/ids";
import { useState } from "react";
import { asOption, DiscordListField, LOST_VALUE, Notice, useWorkflowValues } from "./discord-pickers";
import { OptionPicker, type PickerOption } from "@/components/shared/fields/option-picker";

interface ValueFieldProps {
  id: string;
  value: string;
  placeholder?: string;
  onChange(value: string): void;
}

/** The picker's value for a member that isn't in the workflow. */
const BY_ID = "discord:id";

/** A Discord member: somebody from the event or an earlier step, or one fixed account by its id. */
export function DiscordUserField({ id, value, placeholder, onChange }: ValueFieldProps) {
  const people = useWorkflowValues("discordPerson");
  const stored = asOption(value);
  const fixed = isSnowflake(stored);
  const known = people.some((person) => person.value === stored);
  const [byId, setById] = useState(fixed);
  // Typed text that isn't an id yet stays in the box and out of the workflow.
  const [typed, setTyped] = useState(fixed ? stored : "");
  const showId = fixed || (byId && !known);
  return (
    <div className="space-y-2">
      <OptionPicker
        id={id}
        value={known ? stored : showId ? BY_ID : stored}
        placeholder={stored ? LOST_VALUE : (placeholder ?? "Pick who")}
        options={[
          ...(placeholder ? [{ value: "", label: placeholder }] : []),
          ...people.map((person) => ({ ...person, label: `The ${person.label.toLowerCase()}` })),
          { value: BY_ID, label: "Someone by their Discord user ID…" },
        ]}
        onChange={(next) => {
          setById(next === BY_ID);
          if (next !== BY_ID) onChange(next);
          else if (isSnowflake(typed)) onChange(typed);
        }}
      />
      {showId && (
        <>
          <Input
            id={`${id}-user-id`}
            inputMode="numeric"
            value={typed}
            aria-label="Discord user ID"
            placeholder="Discord user ID"
            onChange={(e) => {
              const next = e.target.value.trim();
              setTyped(next);
              onChange(isSnowflake(next) ? next : "");
            }}
          />
          {typed !== "" && !isSnowflake(typed) && <Notice wrong>That isn&apos;t a user ID: it&apos;s a long number.</Notice>}
          <Notice>In Discord, switch on Developer Mode under Settings › Advanced. Then right-click the person and pick Copy User ID.</Notice>
        </>
      )}
    </div>
  );
}

const SENT_BEFORE = {
  discord_message: { marker: "discordMessage", pick: "Pick a message", none: "There's no message to pick yet. Put a step that sends one before this step." },
  discord_poll: { marker: "discordPoll", pick: "Pick a poll", none: 'There\'s no Discord poll to pick yet. Put the step "Start a Discord poll" before this step.' },
} as const;

/** A message or poll this workflow sent before this step. */
export function DiscordMessageField({ id, kind, value, onChange }: ValueFieldProps & { kind: keyof typeof SENT_BEFORE }) {
  const { marker, pick, none } = SENT_BEFORE[kind];
  const messages = useWorkflowValues(marker);
  const stored = asOption(value);
  return (
    <div className="space-y-2">
      <OptionPicker
        id={id}
        value={stored}
        placeholder={stored ? LOST_VALUE : pick}
        options={messages.map((message) => ({ ...message, label: message.detail ?? message.label, detail: undefined }))}
        onChange={onChange}
      />
      {messages.length === 0 && <Notice>{none}</Notice>}
    </div>
  );
}

const EVERYBODY: PickerOption[] = [
  { value: "", label: "Nobody" },
  { value: "here", label: "@here", detail: "Who is online" },
  { value: "everyone", label: "@everyone", detail: "The whole server" },
];

/** Who a Discord message pings: nobody, everybody, a role, or the person from the event. */
export function DiscordPingField({ id, value, hasIssue, onChange }: ValueFieldProps & { hasIssue: boolean }) {
  const people = useWorkflowValues("discordPerson");
  const ping = readPing(value);
  return (
    <div className="space-y-2">
      <DiscordListField
        id={id}
        value={value}
        hasIssue={hasIssue}
        kind="role"
        extra={[...EVERYBODY, ...people.map((person) => ({ ...person, label: `The ${person.label.toLowerCase()}` }))]}
        onChange={onChange}
      />
      {(ping?.kind === "everyone" || ping?.kind === "here") && <Notice>Every time this runs, all of them get a notification.</Notice>}
    </div>
  );
}
