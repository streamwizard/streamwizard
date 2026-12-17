"use client";

import type { FieldDef } from "@repo/workflows/catalog/types";
import type { Condition } from "@repo/workflows/conditions/evaluate";
import { Input, NativeSelect, NativeSelectOption, Switch } from "@repo/ui";
import { listVariables } from "@repo/workflows/definition/variables";
import Link from "next/link";
import { useMemo } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { AudienceField } from "./audience-field";
import { ConditionField } from "./condition-field";
import { CooldownField } from "./cooldown-field";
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
    <NativeSelect id={id} value={asText(value)} onChange={(e) => onChange(e.target.value)}>
      <NativeSelectOption value="">Pick a player</NativeSelectOption>
      {players.map((player) => (
        <NativeSelectOption key={player.id} value={player.id}>
          {player.label} ({player.sceneName})
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

function RewardSelect({ id, value, onChange }: { id: string; value: unknown; onChange(value: string | undefined): void }) {
  const { rewards } = useBuilderOptions();
  if (rewards === null) {
    return <p className="text-muted-foreground text-sm">Couldn't load your rewards from Twitch. It runs on any reward for now.</p>;
  }
  return (
    <NativeSelect id={id} value={asText(value)} onChange={(e) => onChange(e.target.value || undefined)}>
      <NativeSelectOption value="">Any reward</NativeSelectOption>
      {rewards.map((reward) => (
        <NativeSelectOption key={reward.id} value={reward.id}>
          {reward.title}
        </NativeSelectOption>
      ))}
    </NativeSelect>
  );
}

/** A person from the event (the raider, the gifter), stored as "{{ event.from.id }}". */
function PersonSelect({ id, value, placeholder, onChange }: { id: string; value: unknown; placeholder?: string; onChange(value: string): void }) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const people = useMemo(() => listVariables(definition).filter((v) => v.person), [definition]);
  const text = asText(value);
  const path = singleValuePath(text);
  const known = path !== null && people.some((p) => p.path === path);
  return (
    <NativeSelect id={id} value={known ? path : text} onChange={(e) => onChange(e.target.value && valueToken(e.target.value))}>
      <NativeSelectOption value="">{placeholder ?? "Pick who"}</NativeSelectOption>
      {people.map((person) => (
        <NativeSelectOption key={person.path} value={person.path}>
          The {person.person?.toLowerCase()}
        </NativeSelectOption>
      ))}
      {text && !known && <NativeSelectOption value={text}>Not a person from this event, pick again</NativeSelectOption>}
    </NativeSelect>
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
      return <Input id={id} value={asText(value)} placeholder={field.placeholder} onChange={(e) => onChange(e.target.value)} />;
    case "number":
      return <Input id={id} type="number" value={asText(value)} placeholder={field.placeholder} onChange={(e) => onChange(asNumber(e.target.value))} />;
    case "duration_seconds":
      return (
        <div className="flex items-center gap-2">
          <Input id={id} type="number" min={0} className="w-28" value={asText(value)} onChange={(e) => onChange(asNumber(e.target.value))} />
          <span className="text-muted-foreground text-sm">seconds</span>
        </div>
      );
    case "boolean":
      return <Switch id={id} checked={value === true} onCheckedChange={onChange} />;
    case "select":
      return (
        <NativeSelect id={id} value={asText(value)} onChange={(e) => onChange(e.target.value)}>
          {(field.options ?? []).map((option) => (
            <NativeSelectOption key={option.value} value={option.value}>
              {option.label}
            </NativeSelectOption>
          ))}
        </NativeSelect>
      );
    case "condition":
      return <ConditionField value={value} onChange={(next: Condition) => onChange(next)} />;
    case "audience":
      return <AudienceField id={id} value={value} onChange={onChange} />;
    case "cooldown":
      return <CooldownField id={id} value={value} onChange={onChange} />;
    case "overlay_player":
      return <PlayerSelect id={id} value={value} onChange={onChange} />;
    case "reward":
      return <RewardSelect id={id} value={value} onChange={onChange} />;
  }
}
