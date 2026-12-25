"use client";

import { useState } from "react";
import { ExternalLink, Plus } from "lucide-react";
import { DISCORD_LIMITS, createButton, type ButtonsElement as Buttons, type MessageButton, type VariableDefinition } from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { Popover, PopoverContent, PopoverTrigger } from "../ui/popover";
import { ButtonForm } from "./button-form";
import { NEW_BUTTON_LABEL } from "./button-kinds";
import { STYLE_COLOR } from "./discord-styles";
import { RichTextView } from "./rich-text-view";
import type { ButtonChoices } from "./types";

interface ButtonsElementProps {
  row: Buttons;
  variables: VariableDefinition[];
  choices: ButtonChoices;
  disabled?: boolean;
  onChange: (patch: Partial<Omit<Buttons, "id" | "type">>) => void;
}

/** A row of Discord buttons. Click one to change what it says and does. */
export function ButtonsElement({ row, variables, choices, disabled, onChange }: ButtonsElementProps) {
  const [openId, setOpenId] = useState<string | null>(null);

  const setButton = (next: MessageButton) => onChange({ buttons: row.buttons.map((button) => (button.id === next.id ? next : button)) });
  const full = row.buttons.length >= DISCORD_LIMITS.buttonsPerRow;

  const add = () => {
    const button = createButton({ kind: "link", label: NEW_BUTTON_LABEL, url: "" });
    onChange({ buttons: [...row.buttons, button] });
    setOpenId(button.id);
  };

  return (
    <div className="flex max-w-[520px] flex-wrap items-center gap-2">
      {row.buttons.map((button) => (
        <Popover key={button.id} open={openId === button.id} onOpenChange={(open) => setOpenId(open ? button.id : null)}>
          <PopoverTrigger asChild>
            <button
              type="button"
              disabled={disabled}
              aria-label={`Edit button ${button.label || "without a label"}`}
              className="flex h-8 min-w-[60px] max-w-full items-center justify-center gap-1.5 rounded-lg px-3 text-sm font-medium text-white outline-none transition-[filter] hover:brightness-110 focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-not-allowed"
              style={{ backgroundColor: STYLE_COLOR[button.kind === "link" ? "secondary" : button.style] }}
            >
              <span className={cn("truncate", !button.label.trim() && "italic text-white/60")}>
                {button.label.trim() ? <RichTextView text={button.label} variables={variables} plain /> : "No label"}
              </span>
              {button.kind === "link" && <ExternalLink className="size-3.5 shrink-0" />}
            </button>
          </PopoverTrigger>
          <PopoverContent align="start" className="w-80 p-3">
            <ButtonForm
              button={button}
              choices={choices}
              onChange={setButton}
              onRemove={() => {
                setOpenId(null);
                onChange({ buttons: row.buttons.filter((b) => b.id !== button.id) });
              }}
            />
          </PopoverContent>
        </Popover>
      ))}
      <button
        type="button"
        onClick={add}
        disabled={disabled || full}
        title={full ? `Discord allows ${DISCORD_LIMITS.buttonsPerRow} buttons in a row. Add another row for more.` : "Add a button"}
        aria-label="Add a button"
        className="flex size-8 items-center justify-center rounded-lg border border-dashed border-white/25 text-[#949ba4] outline-none hover:border-white/50 hover:text-white focus-visible:ring-2 focus-visible:ring-white/70 disabled:cursor-not-allowed disabled:opacity-40"
      >
        <Plus className="size-4" />
      </button>
    </div>
  );
}
