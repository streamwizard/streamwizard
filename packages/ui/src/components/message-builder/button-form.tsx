"use client";

import { useId } from "react";
import { Trash2 } from "lucide-react";
import { BUTTON_STYLES, DISCORD_LIMITS, getButtonAction, type ButtonStyle, type MessageButton } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { Button } from "../ui/button";
import { Input } from "../ui/input";
import { Label } from "../ui/label";
import { NativeSelect, NativeSelectOption } from "../ui/native-select";
import { offeredActions, offeredKinds, withKind } from "./button-kinds";
import { STYLE_COLOR } from "./discord-styles";
import { normalizeUrl } from "./links";
import type { ButtonChoices } from "./types";

const STYLE_NAME: Record<ButtonStyle, string> = { primary: "Blurple", secondary: "Grey", success: "Green", danger: "Red" };

interface ButtonFormProps {
  button: MessageButton;
  choices: ButtonChoices;
  onChange: (next: MessageButton) => void;
  onRemove: () => void;
  /** Puts the cursor in the label. */
  autoFocus?: boolean;
}

/** What a button says and does. */
export function ButtonForm({ button, choices, onChange, onRemove, autoFocus }: ButtonFormProps) {
  const id = useId();
  const kinds = offeredKinds(choices, button.kind);

  return (
    <div className="space-y-3">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-label`} className="text-xs">
          Label
        </Label>
        <Input
          id={`${id}-label`}
          value={button.label}
          maxLength={DISCORD_LIMITS.buttonLabel}
          onChange={(e) => onChange({ ...button, label: e.target.value })}
          placeholder="Link your account"
          autoFocus={autoFocus}
          className="h-8"
        />
      </div>

      {kinds.length > 1 && (
        <div role="radiogroup" aria-label="What the button does" className="grid grid-cols-2 gap-1 rounded-md bg-muted p-1 text-xs font-medium">
          {kinds.map(({ kind, name }) => (
            <button
              key={kind}
              type="button"
              role="radio"
              aria-checked={button.kind === kind}
              onClick={() => onChange(withKind(button, kind, choices))}
              className={cn(
                "rounded px-2 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring",
                button.kind === kind ? "bg-background shadow-sm" : "text-muted-foreground hover:text-foreground",
              )}
            >
              {name}
            </button>
          ))}
        </div>
      )}

      {button.kind === "link" ? (
        <LinkField url={button.url} onChange={(url) => onChange({ ...button, url })} />
      ) : (
        <>
          <TargetField button={button} choices={choices} onChange={onChange} />
          <StyleField style={button.style} onChange={(style) => onChange({ ...button, style })} />
        </>
      )}

      <div className="flex justify-end">
        <Button type="button" variant="ghost" size="sm" onClick={onRemove}>
          <Trash2 />
          Remove button
        </Button>
      </div>
    </div>
  );
}

function LinkField({ url, onChange }: { url: string; onChange: (url: string) => void }) {
  const id = useId();
  const bad = url.trim() !== "" && normalizeUrl(url) === null;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">
        Link
      </Label>
      <Input
        id={id}
        value={url}
        onChange={(e) => onChange(e.target.value)}
        // "twitch.tv/you" becomes "https://twitch.tv/you" once typing is done.
        onBlur={() => {
          const whole = normalizeUrl(url);
          if (whole && whole !== url) onChange(whole);
        }}
        placeholder="https://twitch.tv/your-channel"
        inputMode="url"
        spellCheck={false}
        aria-invalid={bad || undefined}
        aria-describedby={bad ? `${id}-error` : undefined}
        className="h-8"
      />
      {bad && (
        <p id={`${id}-error`} className="text-xs text-destructive">
          Enter a web address, like https://twitch.tv/your-channel.
        </p>
      )}
    </div>
  );
}

type TargetButton = Exclude<MessageButton, { kind: "link" }>;

/** Which action, role or workflow a press is about. */
function TargetField({ button, choices, onChange }: { button: TargetButton; choices: ButtonChoices; onChange: (next: MessageButton) => void }) {
  if (button.kind === "role") {
    const roles = choices.roles ?? [];
    return (
      <PickField
        label="Role"
        value={button.roleId}
        options={roles.map((role) => ({ value: role.id, label: role.name }))}
        placeholder="Pick a role"
        gone="The role this button had isn't in the list any more. Pick another one."
        hint={roles.length > 0 ? "A press gives the role, and a second press takes it off again." : "There are no roles to pick yet."}
        onChange={(roleId) => onChange({ ...button, roleId })}
      />
    );
  }
  if (button.kind === "workflow") {
    const names = choices.workflows ?? [];
    return (
      <PickField
        label="Workflow"
        value={button.name}
        options={names.map((name) => ({ value: name, label: name }))}
        placeholder="Pick a workflow"
        gone={`No workflow starts on "${button.name}" any more. Pick another one.`}
        hint={names.length > 0 ? "Starts every workflow that waits for this button." : "No workflow starts on a button yet."}
        onChange={(name) => onChange({ ...button, name })}
      />
    );
  }
  return (
    <PickField
      label="Action"
      value={button.action}
      options={offeredActions(choices).map((action) => ({ value: action.key, label: action.label }))}
      placeholder="Pick an action"
      gone="This action isn't available here. Pick another one."
      hint={getButtonAction(button.action)?.description}
      onChange={(action) => onChange({ ...button, action })}
    />
  );
}

interface PickFieldProps {
  label: string;
  value: string;
  options: { value: string; label: string }[];
  placeholder: string;
  /** Shown when the button points at something that isn't among the options. */
  gone: string;
  hint?: string;
  onChange: (value: string) => void;
}

function PickField({ label, value, options, placeholder, gone, hint, onChange }: PickFieldProps) {
  const id = useId();
  const known = options.some((option) => option.value === value);
  const lost = value !== "" && !known;
  return (
    <div className="space-y-1.5">
      <Label htmlFor={id} className="text-xs">
        {label}
      </Label>
      <NativeSelect
        id={id}
        value={known ? value : ""}
        onChange={(e) => onChange(e.target.value)}
        disabled={options.length === 0}
        aria-invalid={lost || undefined}
        aria-describedby={lost || hint ? `${id}-hint` : undefined}
        size="sm"
      >
        {!known && <NativeSelectOption value="">{placeholder}</NativeSelectOption>}
        {options.map((option) => (
          <NativeSelectOption key={option.value} value={option.value}>
            {option.label}
          </NativeSelectOption>
        ))}
      </NativeSelect>
      {(lost || hint) && (
        <p id={`${id}-hint`} className={cn("text-xs", lost ? "text-destructive" : "text-muted-foreground")}>
          {lost ? gone : hint}
        </p>
      )}
    </div>
  );
}

function StyleField({ style: picked, onChange }: { style: ButtonStyle; onChange: (style: ButtonStyle) => void }) {
  const id = useId();
  return (
    <div className="space-y-1.5">
      <span className="text-xs font-medium" id={id}>
        Colour
      </span>
      <div role="radiogroup" aria-labelledby={id} className="flex gap-1.5">
        {BUTTON_STYLES.map((style) => (
          <button
            key={style}
            type="button"
            role="radio"
            aria-checked={picked === style}
            aria-label={STYLE_NAME[style]}
            title={STYLE_NAME[style]}
            onClick={() => onChange(style)}
            className={cn(
              "size-7 rounded-md outline-none ring-offset-2 ring-offset-popover focus-visible:ring-2 focus-visible:ring-ring",
              picked === style && "ring-2 ring-foreground",
            )}
            style={{ backgroundColor: STYLE_COLOR[style] }}
          />
        ))}
      </div>
    </div>
  );
}
