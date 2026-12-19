"use client";

import { useId } from "react";
import {
  MAX_CHALLENGE_COMMANDS,
  MAX_CHALLENGE_TEXT_LENGTH,
  MAX_CHALLENGE_TOKEN_LENGTH,
  type ChallengeCommand,
} from "@repo/cms";
import { EMPTY_COMMAND, commandWarning, movedRow, patchedRow, withRow, withoutRow } from "@/lib/cms/challenge-rows";
import { DraftInput } from "./draft-field";
import { AddRowButton, RowControls, RowWarning, focusRow } from "./row-controls";

// The commands block's list as a table to type in: command, what it does,
// move and delete. An import fills it the same way.

type CommandsChange = (commands: ChallengeCommand[]) => void;

function CommandRow({
  commands,
  index,
  onChange,
}: {
  commands: ChallengeCommand[];
  index: number;
  onChange: CommandsChange;
}) {
  const uid = useId();
  const row = commands[index]!;
  const name = row.command.trim() ? `command ${row.command.trim()}` : `command ${index + 1}`;
  const warning = commandWarning(row);
  const warningId = warning ? `${uid}-warning` : undefined;
  return (
    <li data-row={index} className="space-y-1.5 px-3 py-2">
      <div className="flex items-start gap-2">
        <div className="grid min-w-0 flex-1 gap-2 sm:grid-cols-[minmax(0,2fr)_minmax(0,3fr)]">
          <DraftInput
            data-field="command"
            value={row.command}
            onValueChange={(command) => onChange(patchedRow(commands, index, { command }))}
            maxLength={MAX_CHALLENGE_TOKEN_LENGTH}
            placeholder="/challenge start"
            aria-label={`Command ${index + 1}`}
            aria-invalid={warning !== null && row.command.trim() !== ""}
            aria-describedby={warningId}
            className="font-mono text-xs md:text-xs"
            spellCheck={false}
          />
          <DraftInput
            value={row.description}
            onValueChange={(description) => onChange(patchedRow(commands, index, { description }))}
            maxLength={MAX_CHALLENGE_TEXT_LENGTH}
            placeholder="What it does"
            aria-label={`What ${name} does`}
          />
        </div>
        <RowControls
          name={name}
          canMoveUp={index > 0}
          canMoveDown={index < commands.length - 1}
          onMove={(delta) => {
            onChange(movedRow(commands, index, delta));
            return index + delta;
          }}
          onRemove={() => onChange(withoutRow(commands, index))}
        />
      </div>
      {warningId && <RowWarning id={warningId} text={warning} />}
    </li>
  );
}

export function CommandsEditor({
  commands,
  onChange,
}: {
  commands: ChallengeCommand[];
  onChange: CommandsChange;
}) {
  return (
    <div data-row-list className="space-y-3">
      {commands.length > 0 ? (
        <ul className="divide-y rounded-md border bg-background">
          {commands.map((_, index) => (
            <CommandRow key={index} commands={commands} index={index} onChange={onChange} />
          ))}
        </ul>
      ) : (
        <p className="rounded-md border border-dashed px-4 py-3 text-center text-muted-foreground">
          No commands yet. Add one, or import them from the README.
        </p>
      )}
      <AddRowButton
        label="Add command"
        disabled={commands.length >= MAX_CHALLENGE_COMMANDS}
        disabledHint={`Up to ${MAX_CHALLENGE_COMMANDS} commands.`}
        onAdd={(button) => {
          onChange(withRow(commands, EMPTY_COMMAND, MAX_CHALLENGE_COMMANDS));
          focusRow(button, commands.length, ['[data-field="command"]']);
        }}
      />
    </div>
  );
}
