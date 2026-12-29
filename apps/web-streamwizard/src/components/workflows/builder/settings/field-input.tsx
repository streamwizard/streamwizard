"use client";

import { DISCORD_BUTTONS_MAX, FORUM_TAGS_MAX } from "@repo/workflows/catalog/discord-fields";
import { DISCORD_POLL_LIMITS } from "@repo/workflows/catalog/discord-polls";
import { type FieldDef, type FieldOption, STEP_PRODUCTS } from "@repo/workflows/catalog/types";
import type { Condition } from "@repo/workflows/conditions/evaluate";
import type { ValueKind } from "@repo/workflows/definition/saved-values";
import { Input, Switch } from "@repo/ui";
import { listVariables, startingPerson, variablesBefore } from "@repo/workflows/definition/variables";
import { useEffect, useMemo, useRef, useState } from "react";
import { getTwitchChannel } from "@/actions/workflows/twitch-lookup";
import { requestOrFail } from "@/lib/actions/guard-request";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { useBuilderOptions } from "../builder-options";
import { AudienceField } from "@/components/shared/fields/audience-field";
import { readAudience } from "@/components/shared/fields/audience-value";
import { ButtonLookField } from "./button-look-field";
import { ChoicesField } from "./choices-field";
import { ConditionField } from "./condition-field";
import { CooldownField } from "@/components/shared/fields/cooldown-field";
import { DiscordAnswersField } from "./discord-answers-field";
import { DiscordButtonsField } from "./discord-buttons-field";
import { DiscordEmbedField } from "./discord-embed-field";
import { DiscordChannelField, DiscordListField, DiscordServerField } from "./discord-pickers";
import { DiscordTagsField } from "./discord-tags-field";
import { DiscordMessageField, DiscordPingField, DiscordUserField } from "./discord-value-fields";
import { MediaLinkField } from "./media-link-field";
import { DurationField } from "./duration-field";
import { OneNumberField } from "./one-number-field";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { OverlayElementField } from "./overlay-element-field";
import { PathsField } from "./paths-field";
import { RewardPicker } from "./reward-picker";
import { RandomPathsField } from "./random-paths-field";
import { ScheduleField } from "./schedule-field";
import { SavedValueField } from "./state-key-field";
import { TemplateField } from "./template-field";
import { TwitchLookupHint } from "./twitch-lookup-hint";
import { singleValuePath, valueToken } from "@/components/shared/fields/template-segments";
import { foundAccount, isTakenBack, type TypedAccount } from "./typed-account";

type FieldInputProps = {
  id: string;
  field: FieldDef;
  value: unknown;
  /** The panel says under it what's wrong, so the field doesn't have to. */
  hasIssue?: boolean;
  /** `kind`: what a picked saved value holds, so the step's other settings can follow. */
  onChange(value: unknown, kind?: ValueKind): void;
  /** A change to what the step holds by then, for one that waited for an answer. */
  onUpdate(change: (now: unknown) => unknown): void;
};

function asText(value: unknown): string {
  return typeof value === "string" || typeof value === "number" ? String(value) : "";
}

function asNumber(raw: string): number | undefined {
  if (raw.trim() === "") return undefined;
  const n = Number(raw);
  return Number.isFinite(n) ? n : undefined;
}

const isTwitchId = (text: string) => /^\d{1,20}$/.test(text);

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
  const [account, setAccount] = useState<{ id: string; name: string | null } | null>(null);
  useEffect(() => {
    if (!userId) return;
    let live = true;
    void requestOrFail(() => getTwitchChannel(userId), () => null).then((found) => {
      if (live) setAccount({ id: userId, name: found?.name ?? null });
    });
    return () => {
      live = false;
    };
  }, [userId]);
  return (
    <div className="space-y-1.5">
      {userId && (
        <p className="text-sm">
          {account?.id !== userId ? (
            "Looking up the account…"
          ) : account.name ? (
            <>
              Picked <span className="font-medium">{account.name}</span>
            </>
          ) : (
            "An account is picked, but we can't look up its name right now."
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
 * have when it runs: never its own or a later step's. With `emptyIsStarter`
 * an empty setting is the person who starts the workflow, listed once.
 */
function PersonSelect({ id, value, placeholder, emptyIsStarter, onChange }: { id: string; value: unknown; placeholder?: string; emptyIsStarter: boolean; onChange(value: unknown): void }) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const selectedId = useWorkflowBuilderStore((s) => s.selectedId);
  const people = useMemo(
    () => (selectedId ? variablesBefore(definition, selectedId) : listVariables(definition)).filter((v) => v.person),
    [definition, selectedId],
  );
  const text = asText(value);
  const starter = useMemo(() => (emptyIsStarter ? (startingPerson(definition)?.path ?? null) : null), [definition, emptyIsStarter]);
  const path = text === "" ? starter : singleValuePath(text);
  const known = path !== null && people.some((p) => p.path === path);
  const fixedId = isTwitchId(text) ? text : "";
  // "Someone else" is picked but no account yet; once there is one, the setting itself says so.
  const [other, setOther] = useState(false);
  const showOther = other || fixedId !== "";
  // A field that may be empty ("My own clips") offers the empty choice; a required one just shows "Pick who".
  const empty = placeholder ? [{ value: "", label: placeholder }] : [];
  return (
    <div className="space-y-2">
      <OptionPicker
        id={id}
        value={showOther ? SOMEONE_ELSE : known ? path : ""}
        placeholder={text && !known ? "Not a person from this event, pick again" : "Pick who"}
        options={[
          ...empty,
          // A person from a step names that step, so two "Look up a viewer" steps can be told apart.
          ...people.map((person) => ({ value: person.path, label: `The ${person.person?.toLowerCase()}`, detail: person.path.startsWith("steps.") ? person.source : undefined })),
          { value: SOMEONE_ELSE, label: "Someone else on Twitch…" },
        ]}
        onChange={(next) => {
          setOther(next === SOMEONE_ELSE);
          if (next !== SOMEONE_ELSE) onChange(next === starter ? "" : next && valueToken(next));
        }}
      />
      {showOther && (
        <TwitchAccountInput
          id={id}
          stored={value}
          userId={fixedId}
          onChange={(next) => {
            // Typing on takes the account back: the box stays open.
            setOther(!isTwitchId(asText(next)));
            onChange(next);
          }}
        />
      )}
    </div>
  );
}

/** A choice that needs a product the streamer doesn't have is left out, like a step that does. One picked before stays, and says what it needs. */
function SelectField({ id, value, options, onChange }: { id: string; value: string; options: readonly FieldOption[]; onChange(value: string): void }) {
  const { plan } = useBuilderOptions();
  const drawn = options.flatMap(({ product, ...option }) => {
    if (!product || plan.products.includes(product)) return [option];
    return option.value === value ? [{ ...option, disabledReason: `Comes with ${STEP_PRODUCTS[product]}` }] : [];
  });
  return <OptionPicker id={id} value={value} options={drawn} onChange={onChange} />;
}

/** One setting in the side panel, drawn by its catalog input type. */
export function FieldInput({ id, field, value, hasIssue = false, onChange, onUpdate }: FieldInputProps) {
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
      if (field.oneNumber) return <OneNumberField id={id} value={asText(value)} placeholder={field.placeholder} min={field.min} onChange={onChange} />;
      return <TemplateField id={id} value={asText(value)} placeholder={field.placeholder} ownValues={field.ownValues} onChange={onChange} />;
    case "user":
      return <PersonSelect id={id} value={value} placeholder={field.placeholder} emptyIsStarter={field.emptyIsStarter === true} onChange={onChange} />;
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
      return <SelectField id={id} value={asText(value)} options={field.options ?? []} onChange={onChange} />;
    case "choices":
      return <ChoicesField id={id} value={value} min={field.min ?? 2} max={field.max ?? 5} onChange={onChange} />;
    case "image":
    case "sound":
    case "video":
      return <MediaLinkField id={id} kind={field.input} value={asText(value)} onChange={onChange} />;
    case "discord_embed":
      return <DiscordEmbedField id={id} value={value} onChange={onChange} />;
    case "discord_server":
      return <DiscordServerField id={id} value={asText(value)} placeholder={field.placeholder} hasIssue={hasIssue} onChange={onChange} />;
    case "discord_channel":
      return <DiscordChannelField id={id} value={asText(value)} placeholder={field.placeholder} hasIssue={hasIssue} onChange={onChange} />;
    case "discord_forum":
      return <DiscordListField id={id} kind="forum" value={asText(value)} placeholder={field.placeholder} hasIssue={hasIssue} onChange={onChange} />;
    case "discord_voice":
      return <DiscordListField id={id} kind="voice channel" value={asText(value)} placeholder={field.placeholder} hasIssue={hasIssue} onChange={onChange} />;
    case "discord_tags":
      return <DiscordTagsField id={id} value={value} max={field.max ?? FORUM_TAGS_MAX} hasIssue={hasIssue} onChange={onChange} />;
    case "discord_role":
      return (
        <DiscordListField
          id={id}
          kind="role"
          value={asText(value)}
          placeholder={field.placeholder}
          assignable={field.assignable}
          hasIssue={hasIssue}
          onChange={onChange}
        />
      );
    case "discord_user":
      return <DiscordUserField key={id} id={id} value={asText(value)} placeholder={field.placeholder} onChange={onChange} />;
    case "discord_message":
    case "discord_poll":
      return <DiscordMessageField id={id} kind={field.input} value={asText(value)} onChange={onChange} />;
    case "discord_answers":
      return <DiscordAnswersField id={id} value={value} min={field.min ?? DISCORD_POLL_LIMITS.minAnswers} max={field.max ?? DISCORD_POLL_LIMITS.maxAnswers} onChange={onChange} />;
    case "discord_ping":
      return <DiscordPingField id={id} value={asText(value)} hasIssue={hasIssue} onChange={onChange} />;
    case "discord_buttons":
      return <DiscordButtonsField id={id} value={value} max={field.max ?? DISCORD_BUTTONS_MAX} onChange={onChange} />;
    case "button_look":
      return <ButtonLookField id={id} value={value} onChange={onChange} />;
    case "schedule":
      return <ScheduleField id={id} value={value} onChange={onChange} />;
    case "random_paths":
      return <RandomPathsField id={id} value={value} onChange={onChange} />;
    case "paths":
      return <PathsField id={id} value={value} onChange={onChange} />;
    case "condition":
      return <ConditionField value={value} onChange={(next: Condition) => onChange(next)} />;
    case "audience":
      return <AudienceField value={value} onUpdate={(change) => onUpdate((now) => change(readAudience(now)))} />;
    case "cooldown":
      return <CooldownField id={id} value={value} onChange={onChange} />;
    case "overlay_player":
    case "overlay_element":
    case "overlay_text":
    case "overlay_timer":
      return <OverlayElementField id={id} input={field.input} value={asText(value)} onChange={onChange} />;
    case "reward":
      return <RewardPicker id={id} value={value} oursOnly={field.streamwizardRewards === true} onChange={onChange} />;
    case "state_key":
      return <SavedValueField id={id} scope="channel" value={asText(value)} canCreate={field.canCreate === true} onlyNumbers={field.onlyNumbers === true} onChange={onChange} />;
    case "viewer_state_key":
      return <SavedValueField id={id} scope="viewer" value={asText(value)} canCreate={field.canCreate === true} onlyNumbers={field.onlyNumbers === true} onChange={onChange} />;
  }
}
