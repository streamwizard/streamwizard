"use client";

import type { FieldDef } from "@repo/workflows/catalog/types";
import type { Condition } from "@repo/workflows/conditions/evaluate";
import { Input, Switch } from "@repo/ui";
import { listVariables, variablesBefore } from "@repo/workflows/definition/variables";
import Link from "next/link";
import { useMemo } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { AudienceField } from "./audience-field";
import { ChoicesField } from "./choices-field";
import { ConditionField } from "./condition-field";
import { CooldownField } from "./cooldown-field";
import { DiscordEmbedField } from "./discord-embed-field";
import { ImageLinkField } from "./image-link-field";
import { DurationField } from "./duration-field";
import { OptionPicker } from "./option-picker";
import { PathsField } from "./paths-field";
import { RewardPicker } from "./reward-picker";
import { RandomPathsField } from "./random-paths-field";
import { ScheduleField } from "./schedule-field";
import { TemplateField } from "./template-field";
import { singleValuePath, valueToken } from "./template-segments";

type FieldInputProps = {
  id: string;
  field: FieldDef;
  value: unknown;
  onChange(value: unknown): void;
};

function asText(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function asNumber(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

function PlayerSelect({ id, value, onChange }: { id: string; value: unknown; onChange(value: string): void }) {
  const { players } = useBuilderOptions();
  if (players.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">
        Add a Workflow player to one of your{" "}
        <Link href="/dashboard/overlays" className="text-primary underline">
          overlays
        </Link>{" "}
        first. Steps play their clips and messages in it.
      </p>
    );
  }
  return (
    <OptionPicker
      id={id}
      value={asText(value)}
      placeholder="Pick a player"
      options={players.map((player) => ({ value: player.id, label: player.label, detail: player.sceneName }))}
      onChange={onChange}
    />
  );
}

/**
 * A person from the event (the raider, the gifter) or from an earlier step
 * (a looked-up viewer), stored as "{{ event.from.id }}". Only people the step
 * can have when it runs: never its own or a later step's.
 */
function PersonSelect({ id, value, placeholder, onChange }: { id: string; value: unknown; placeholder?: string; onChange(value: string): void }) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const people = useMemo(
    () => (selectedId ? variablesBefore(definition, selectedId) : listVariables(definition)).filter((v) => v.person),
    [definition, selectedId],
  );
  const text = asText(value);
  const path = singleValuePath(text);
  const known = path !== null && people.some((p) => p.path === path);
  // A field that may be empty ("My own clips") offers the empty choice; a required one just shows "Pick who".
  const empty = placeholder ? [{ value: "", label: placeholder }] : [];
  return (
    <OptionPicker
      id={id}
      value={known ? path : ""}
      placeholder={text && !known ? "Not a person from this event, pick again" : "Pick who"}
      options={[
        ...empty,
        // A person from a step names that step, so two "Look up a viewer" steps can be told apart.
        ...people.map((person) => ({ value: person.path, label: `The ${person.person?.toLowerCase()}`, detail: person.path.startsWith("steps.") ? person.source : undefined })),
      ]}
      onChange={(next) => onChange(next && valueToken(next))}
    />
  );
}

/** One setting in the side panel, drawn by its catalog input type. */
export function FieldInput({ id, field, value, onChange }: FieldInputProps) {
  switch (field.input) {
    case "template":
      return <TemplateField id={id} value={asText(value)} placeholder={field.placeholder} onChange={onChange} />;
    case "user":
      return <PersonSelect id={id} value={value} placeholder={field.placeholder} onChange={onChange} />;
    case "text":
      return (
        <Input
          id={id}
          // A secret (a webhook URL) stays hidden on screen and out of the browser's autofill.
          type={field.secret ? "password" : "text"}
          autoComplete={field.secret ? "off" : undefined}
          value={asText(value)}
          placeholder={field.placeholder}
          onChange={(e) => onChange(e.target.value)}
        />
      );
    case "number":
      return <Input id={id} type="number" value={asText(value)} placeholder={field.placeholder} onChange={(e) => onChange(asNumber(e.target.value))} />;
    case "duration_seconds":
      return <DurationField key={id} id={id} value={value} min={field.min} max={field.max ?? 86_400} onChange={onChange} />;
    case "boolean":
      return <Switch id={id} checked={value === true} onCheckedChange={onChange} />;
    case "select":
      return <OptionPicker id={id} value={asText(value)} options={field.options ?? []} onChange={onChange} />;
    case "choices":
      return <ChoicesField id={id} value={value} min={field.min ?? 2} max={field.max ?? 5} onChange={onChange} />;
    case "image":
      return <ImageLinkField id={id} value={asText(value)} onChange={onChange} />;
    case "image_template":
      return <ImageLinkField id={id} value={asText(value)} template onChange={onChange} />;
    case "discord_embed":
      return <DiscordEmbedField id={id} value={value} onChange={onChange} />;
    case "schedule":
      return <ScheduleField id={id} value={value} onChange={onChange} />;
    case "random_paths":
      return <RandomPathsField id={id} value={value} onChange={onChange} />;
    case "paths":
      return <PathsField id={id} value={value} onChange={onChange} />;
    case "condition":
      return <ConditionField value={value} onChange={(next: Condition) => onChange(next)} />;
    case "audience":
      return <AudienceField id={id} value={value} onChange={onChange} />;
    case "cooldown":
      return <CooldownField id={id} value={value} onChange={onChange} />;
    case "overlay_player":
      return <PlayerSelect id={id} value={value} onChange={onChange} />;
    case "reward":
      return <RewardPicker id={id} value={value} oursOnly={field.streamwizardRewards === true} onChange={onChange} />;
  }
}
