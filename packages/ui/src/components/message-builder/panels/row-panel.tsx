"use client";

import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, ChevronLeft, Trash2 } from "lucide-react";
import { fieldRows, moveFieldRow, moveInFieldRow, removeFieldRow, type EmbedField, type RowSize } from "@repo/discord-message";
import { cn } from "../../../lib/utils";
import { Button } from "../../ui/button";
import { resizeRow, sizesFor } from "../embed-parts";
import { RowSizes } from "../row-size";
import { Group, Panel, PanelFooter } from "./panel-parts";

interface MoveProps {
  label: string;
  /** What it becomes when moved. Null where it can't go. */
  back: EmbedField[] | null;
  on: EmbedField[] | null;
  names: [React.ReactNode, React.ReactNode];
  onChange: (fields: EmbedField[]) => void;
}

const Move = ({ label, back, on, names, onChange }: MoveProps) => (
  <Group label={label} className="grid grid-cols-2">
    {[back, on].map(
      (next, i) =>
        next && (
          // Each keeps its own side, so a second click never hits the other one.
          <Button key={i} variant="outline" className={cn("h-11 md:h-9", i === 1 && "col-start-2")} onClick={() => onChange(next)}>
            {names[i]}
          </Button>
        ),
    )}
  </Group>
);

interface RowPanelProps {
  /** The text somebody clicked. Its row is what this is about. */
  fieldId: string;
  /** All the texts in rows of the block. */
  fields: EmbedField[];
  disabled?: boolean;
  onChange: (fields: EmbedField[]) => void;
  /** Back to the settings of the whole text block. */
  onBack: () => void;
}

/** One row of texts: how many there are next to each other, and where it stands. */
export function RowPanel({ fieldId, fields, disabled, onChange, onBack }: RowPanelProps) {
  const rows = fieldRows(fields);
  const at = rows.findIndex((row) => row.some(({ id }) => id === fieldId));
  const size = (rows[at]?.length ?? 1) as RowSize;

  return (
    <Panel
      title="Row of text"
      place={rows.length > 1 ? `${at + 1} of ${rows.length}` : undefined}
      disabled={disabled}
      aside={
        <Button variant="ghost" size="sm" onClick={onBack}>
          <ChevronLeft /> Text block
        </Button>
      }
    >
      <Group label="Next to each other">
        <RowSizes size={size} sizes={sizesFor(fields, fieldId)} onSize={(next) => next !== size && onChange(resizeRow(fields, fieldId, next))} />
      </Group>
      {rows.length > 1 && (
        <Move
          label="Move the whole row"
          back={moveFieldRow(fields, fieldId, -1)}
          on={moveFieldRow(fields, fieldId, 1)}
          names={[<><ArrowUp /> Up</>, <><ArrowDown /> Down</>]}
          onChange={onChange}
        />
      )}
      {size > 1 && (
        <Move
          label="Move only this text"
          back={moveInFieldRow(fields, fieldId, -1)}
          on={moveInFieldRow(fields, fieldId, 1)}
          names={[<><ArrowLeft /> Left</>, <><ArrowRight /> Right</>]}
          onChange={onChange}
        />
      )}
      <PanelFooter>
        <Button variant="ghost" size="sm" onClick={() => onChange(removeFieldRow(fields, fieldId))}>
          <Trash2 /> {size > 1 ? "Remove the whole row" : "Remove this row"}
        </Button>
      </PanelFooter>
    </Panel>
  );
}
