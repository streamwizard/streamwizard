"use client";

import type { FieldDef } from "@repo/workflows/catalog/types";
import type { Condition } from "@repo/workflows/conditions/evaluate";
import { Input, Switch } from "@repo/ui";
import { listVariables, variablesBefore } from "@repo/workflows/definition/variables";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { getTwitchChannel, type TwitchChannelMatch } from "@/actions/workflows/twitch-lookup";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { AudienceField } from "./audience-field";
import { ChoicesField } from "./choices-field";
import { ConditionField } from "./condition-field";
import { CooldownField } from "./cooldown-field";
import { DiscordEmbedField } from "./discord-embed-field";
import { MediaLinkField } from "./media-link-field";
import { DurationField } from "./duration-field";
import { OptionPicker } from "./option-picker";
import { PathsField } from "./paths-field";
import { RewardPicker } from "./reward-picker";
import { RandomPathsField } from "./random-paths-field";
import { ScheduleField } from "./schedule-field";
import { TemplateField } from "./template-field";
import { TwitchLookupHint } from "./twitch-lookup-hint";
import { singleValuePath, valueToken } from "./template-segments";
import { foundAccount, isTakenBack, type TypedAccount } from "./typed-account";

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

/** The picker's value for "someone else on Twitch", and how a fixed account's id shows in it. */
const SOMEONE_ELSE = "twitch:other";

/**
 * A fixed Twitch account picked by name: typed, checked against Twitch, and
 * stored as its user id. Shows the account's name for an id already stored.
 * Only the exact name counts: typing on puts back what was stored before.
 */
function TwitchAccountInput({ id, stored, userId, onChange }: { id: string; stored: unknown; userId: string; onChange(value: unknown): void }) {
  const [name, setName] = useState("");
  const typed = useRef<TypedAccount | null>(null);
  const changeName = (next: string) => {
    if (isTakenBack(typed.current, stored, name, next)) {
      onChange(typed.current.before);
      typed.current = null;
    }
    setName(next);
  };
  const [account, setAccount] = useState<TwitchChannelMatch | null>(null);
  useEffect(() => {
    if (!userId) return;
    let live = true;
    void getTwitchChannel(userId).then((found) => {
      if (live) setAccount(found);
    });
    return () => {
      live = false;
    };
  }, [userId]);
  return (
    <div className="space-y-1.5">
      {userId && (
        <p className="text-sm">
          {account?.id === userId ? (
            <>
              Picked <span className="font-medium">{account.name}</span>
            </>
          ) : (
            "Looking up the account…"
          )}
        </p>
      )}
      <Input id={`${id}-twitch`} value={name} placeholder={userId ? "Type another Twitch name" : "Type a Twitch name"} onChange={(e) => changeName(e.target.value)} />
      <TwitchLookupHint
        kind="channel"
        value={name}
        onPick={changeName}
        onFound={(match) => {
          if (match.key === userId) return;
          typed.current = foundAccount(typed.current, stored, match.key);
          onChange(match.key);
        }}
      />
    </div>
  );
}

/**
 * A person from the event (the raider, the gifter) or from an earlier step
 * (a looked-up viewer), stored as "{{ event.from.id }}", or a fixed Twitch
 * account picked by name, stored as its user id. Only people the step can
 * have when it runs: never its own or a later step's.
 */
function PersonSelect({ id, value, placeholder, onChange }: { id: string; value: unknown; placeholder?: string; onChange(value: unknown): void }) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const people = useMemo(
    () => (selectedId ? variablesBefore(definition, selectedId) : listVariables(definition)).filter((v) => v.person),
    [definition, selectedId],
  );
  const text = asText(value);
  const path = singleValuePath(text);
  const known = path !== null && people.some((p) => p.path === path);
  const fixedId = /^\d{1,20}$/.test(text) ? text : "";
  const [other, setOther] = useState(fixedId !== "");
  const showOther = other || fixedId !== "";
  // A field that may be empty ("My own clips") offers the empty choice; a required one just shows "Pick who".
  const empty = placeholder ? [{ value: "", label: placeholder }] : [];
  return (
    <div className="space-y-2">
      <OptionPicker
        id={id}
        value={known ? path : showOther ? SOMEONE_ELSE : ""}
        placeholder={text && !known ? "Not a person from this event, pick again" : "Pick who"}
        options={[
          ...empty,
          // A person from a step names that step, so two "Look up a viewer" steps can be told apart.
          ...people.map((person) => ({ value: person.path, label: `The ${person.person?.toLowerCase()}`, detail: person.path.startsWith("steps.") ? person.source : undefined })),
          { value: SOMEONE_ELSE, label: "Someone else on Twitch…" },
        ]}
        onChange={(next) => {
          setOther(next === SOMEONE_ELSE);
          if (next !== SOMEONE_ELSE) onChange(next && valueToken(next));
        }}
      />
      {showOther && <TwitchAccountInput id={id} stored={value} userId={fixedId} onChange={onChange} />}
    </div>
  );
}

/** One setting in the side panel, drawn by its catalog input type. */
export function FieldInput({ id, field, value, onChange }: FieldInputProps) {
  switch (field.input) {
    case "template":
      if (field.twitchLookup) {
        return (
          <div className="space-y-1.5">
            <TemplateField id={id} value={asText(value)} placeholder={field.placeholder} onChange={onChange} />
            <TwitchLookupHint kind={field.twitchLookup} value={asText(value)} onPick={onChange} />
          </div>
        );
      }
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
    case "sound":
    case "video":
      return <MediaLinkField id={id} kind={field.input} value={asText(value)} onChange={onChange} />;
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
