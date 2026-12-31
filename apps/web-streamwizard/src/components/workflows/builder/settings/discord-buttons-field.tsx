"use client";

import { Button, Input, Label } from "@repo/ui";
import { BUTTON_NAME_MAX, DISCORD_BUTTON_STYLES, type DiscordButton } from "@repo/workflows/catalog/discord-fields";
import { Plus, X } from "lucide-react";
import { newButton, readButtons } from "./discord-buttons-value";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { TemplateField } from "./template-field";

/** What Discord makes of each style, by its color. */
const STYLE_LABELS: Record<(typeof DISCORD_BUTTON_STYLES)[number], string> = {
  primary: "Blue",
  secondary: "Grey",
  success: "Green",
  danger: "Red",
};
const STYLES = DISCORD_BUTTON_STYLES.map((style) => ({ value: style, label: STYLE_LABELS[style] }));

interface DiscordButtonsFieldProps {
  id: string;
  value: unknown;
  max: number;
  onChange(value: DiscordButton[]): void;
}

/** The buttons under a Discord message, in the order they stand there. */
export function DiscordButtonsField({ id, value, max, onChange }: DiscordButtonsFieldProps) {
  const buttons = readButtons(value);
  const set = (index: number, patch: Partial<DiscordButton>) => onChange(buttons.map((button, i) => (i === index ? { ...button, ...patch } : button)));

  return (
    <div className="space-y-2">
      {buttons.map((button, index) => (
        <div key={button.id} role="group" aria-label={`Button ${index + 1}`} className="bg-muted/30 space-y-3 rounded-lg border p-3">
          <div className="flex items-center justify-between gap-2">
            <p className="text-xs font-medium">Button {index + 1}</p>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="-my-1 h-7 w-7"
              aria-label={`Remove button ${index + 1}`}
              onClick={() => onChange(buttons.filter((_, i) => i !== index))}
            >
              <X className="h-4 w-4" />
            </Button>
          </div>
          <div className="space-y-1">
            <Label id={`${id}-${button.id}-label`} htmlFor={`${id}-${button.id}`} className="text-xs">
              Text on it
            </Label>
            <TemplateField id={`${id}-${button.id}`} value={button.label} placeholder="Count me in" onChange={(label) => set(index, { label })} />
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-${button.id}-name`} className="text-xs">
              Name
            </Label>
            <Input
              id={`${id}-${button.id}-name`}
              value={button.name}
              maxLength={BUTTON_NAME_MAX}
              placeholder="count-me-in"
              onChange={(e) => set(index, { name: e.target.value })}
            />
            <p className="text-muted-foreground text-xs">People don&apos;t see this. Use the same name where a workflow listens for the button.</p>
          </div>
          <div className="space-y-1">
            <Label htmlFor={`${id}-${button.id}-style`} className="text-xs">
              Color
            </Label>
            <OptionPicker
              id={`${id}-${button.id}-style`}
              value={button.style}
              options={STYLES}
              onChange={(style) => set(index, { style: style as DiscordButton["style"] })}
            />
          </div>
        </div>
      ))}
      <Button
        id={buttons.length === 0 ? id : undefined}
        type="button"
        variant="outline"
        size="sm"
        disabled={buttons.length >= max}
        onClick={() => onChange([...buttons, newButton(buttons)])}
      >
        <Plus className="h-4 w-4" /> Add a button
      </Button>
      {buttons.length >= max && <p className="text-muted-foreground text-xs">{`That's all: Discord shows ${max} buttons in a row.`}</p>}
    </div>
  );
}
