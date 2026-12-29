"use client";

import { Plus } from "lucide-react";
import { DISCORD_LIMITS, type ButtonsElement } from "@repo/discord-message";
import { Button } from "../../ui/button";
import { Choice, Note, Panel } from "./panel-parts";
import { ButtonForm } from "../button-form";
import { newButton } from "../button-kinds";
import { OnlyOneSwitch } from "../only-one-switch";
import type { ButtonChoices } from "../types";

/** The button somebody clicked. `focus` goes up with each click, and the cursor then goes in its label. */
export interface PickedButton {
  id: string;
  focus: number;
}

interface ButtonsPanelProps {
  row: ButtonsElement;
  place?: string;
  choices: ButtonChoices;
  picked: PickedButton | null;
  onPick: (id: string) => void;
  disabled?: boolean;
  onChange: (patch: Partial<Pick<ButtonsElement, "buttons" | "onlyOne">>) => void;
}

/** What the buttons in a row say and do, one at a time. */
export function ButtonsPanel({ row, place, choices, picked, onPick, disabled, onChange }: ButtonsPanelProps) {
  const { buttons } = row;
  const button = buttons.find(({ id }) => id === picked?.id) ?? buttons[0];
  const focus = button && button.id === picked?.id ? picked.focus : 0;

  return (
    <Panel title="Buttons" place={place} disabled={disabled}>
      {buttons.length > 1 && (
        <div role="group" aria-label="Which button" className="flex flex-wrap gap-1.5">
          {buttons.map(({ id, label }) => (
            <Choice key={id} picked={id === button?.id} className="max-w-full" onClick={() => onPick(id)}>
              <span className="truncate">{label.trim() || "No label"}</span>
            </Choice>
          ))}
        </div>
      )}
      {button && (
        <ButtonForm
          key={`${button.id} ${focus}`}
          button={button}
          choices={choices}
          autoFocus={focus > 0}
          onChange={(next) => onChange({ buttons: buttons.map((other) => (other.id === next.id ? next : other)) })}
          onRemove={() => onChange({ buttons: buttons.filter(({ id }) => id !== button.id) })}
        />
      )}
      <OnlyOneSwitch row={row} onChange={onChange} />
      <div className="border-t pt-3">
        {buttons.length < DISCORD_LIMITS.buttonsPerRow ? (
          <Button
            variant="outline"
            size="sm"
            onClick={() => {
              const added = newButton();
              onChange({ buttons: [...buttons, added] });
              onPick(added.id);
            }}
          >
            <Plus /> Add a button
          </Button>
        ) : (
          <Note>Discord allows {DISCORD_LIMITS.buttonsPerRow} buttons in a row. Add another row for more.</Note>
        )}
      </div>
    </Panel>
  );
}
