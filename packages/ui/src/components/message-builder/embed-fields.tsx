"use client";

import { useId, useState } from "react";
import {
  DndContext,
  KeyboardSensor,
  PointerSensor,
  useSensor,
  useSensors,
  type ClientRect,
  type CollisionDetection,
  type DragEndEvent,
  type DragMoveEvent,
} from "@dnd-kit/core";
import { dropField, fieldRows, hasRoomFor, removeField, rowColumns, type EmbedField, type FieldDropSide, type RowSize } from "@repo/discord-message";
import { FieldShell } from "./embed-field";
import { resizeRow, sizesFor } from "./embed-parts";

// The rows of small texts in a text block, which Discord calls fields. Drag one
// to the left or right edge of another and it joins that row; drag it to the
// top or bottom half and it gets a row of its own. This drag context sits
// inside the one that reorders whole elements.

interface Drop {
  targetId: string;
  side: FieldDropSide;
}

/** How far in from the left or right edge still counts as "beside". */
const BESIDE = 0.3;

const distanceTo = (rect: ClientRect, x: number, y: number) =>
  Math.hypot(Math.max(rect.left - x, 0, x - rect.right), Math.max(rect.top - y, 0, y - rect.bottom));

function sideOf(rect: ClientRect, x: number, y: number, hasRoom: boolean): FieldDropSide {
  const across = hasRoom ? (x - rect.left) / rect.width : 0.5;
  if (across < BESIDE) return "left";
  if (across > 1 - BESIDE) return "right";
  return y < rect.top + rect.height / 2 ? "above" : "below";
}

/**
 * The field under the pointer, or the nearest one, with the side of it the
 * pointer is on. A keyboard drag has no pointer: the middle of the moved field
 * stands in. Nothing while still over the field's own spot, so letting go
 * there changes nothing.
 */
const collisionIn = (fields: EmbedField[]): CollisionDetection => ({ active, collisionRect, droppableRects, droppableContainers, pointerCoordinates }) => {
  const x = pointerCoordinates?.x ?? collisionRect.left + collisionRect.width / 2;
  const y = pointerCoordinates?.y ?? collisionRect.top + collisionRect.height / 2;

  const home = droppableRects.get(active.id);
  if (home && distanceTo(home, x, y) === 0) return [];

  let best: { id: string | number; rect: ClientRect; distance: number } | null = null;
  for (const container of droppableContainers) {
    const rect = droppableRects.get(container.id);
    if (!rect || container.id === active.id) continue;
    const distance = distanceTo(rect, x, y);
    if (!best || distance < best.distance) best = { id: container.id, rect, distance };
  }
  if (!best) return [];
  const match = droppableContainers.find((container) => container.id === best.id);
  return [{ id: best.id, data: { droppableContainer: match, value: best.distance, side: sideOf(best.rect, x, y, hasRoomFor(fields, String(active.id), String(best.id))) } }];
};

function dropOf(event: DragMoveEvent | DragEndEvent): Drop | null {
  const hit = event.collisions?.[0];
  const side = hit?.data?.side as FieldDropSide | undefined;
  return hit && side ? { targetId: String(hit.id), side } : null;
}

// Twelve columns, as Discord has: one field fills the row, two halve it, three take a third each.
const SPAN: Record<number, string> = { 1: "sm:col-span-12", 2: "sm:col-span-6", 3: "sm:col-span-4" };

interface EmbedFieldsProps {
  fields: EmbedField[];
  disabled?: boolean;
  /** The field somebody clicked: that one shows its tools. */
  pickedId: string | null;
  onPick: (id: string) => void;
  onChange: (fields: EmbedField[]) => void;
  /** The button that puts a link in this field. */
  linkMenu: (field: EmbedField, button: React.ReactNode) => React.ReactNode;
  /** The field's heading and text. The controls around them are added here. */
  children: (field: EmbedField) => React.ReactNode;
}

export function EmbedFields({ fields, disabled, pickedId, onPick, onChange, linkMenu, children }: EmbedFieldsProps) {
  // Without a fixed id dnd-kit numbers its aria-describedby per render, which differs between server and client.
  const dndId = useId();
  const sensors = useSensors(
    // A few pixels of slack, so a click on the handle isn't a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor),
  );
  const [drop, setDrop] = useState<Drop | null>(null);

  const rows = fieldRows(fields);
  const columns = rowColumns(rows);
  // Above and below apply to the whole row, so the whole row shows the line.
  const dropRow = drop && (drop.side === "above" || drop.side === "below") ? rows.find((row) => row.some((f) => f.id === drop.targetId)) : null;

  return (
    <DndContext
      id={dndId}
      sensors={sensors}
      collisionDetection={collisionIn(fields)}
      onDragMove={(event) => {
        const next = dropOf(event);
        setDrop((current) => (current?.targetId === next?.targetId && current?.side === next?.side ? current : next));
      }}
      onDragEnd={(event) => {
        const landed = dropOf(event);
        setDrop(null);
        if (landed) onChange(dropField(fields, String(event.active.id), landed.targetId, landed.side));
      }}
      onDragCancel={() => setDrop(null)}
    >
      <div className="grid grid-cols-1 gap-x-4 gap-y-2.5 sm:grid-cols-12">
        {/* One flat list: a field that goes to another line stays the same one. */}
        {rows.flatMap((row, at) =>
          row.map((field, i) => (
            <FieldShell
              key={field.id}
              field={field}
              span={SPAN[columns[at]!] ?? "sm:col-span-12"}
              first={i === 0}
              draggable={fields.length > 1}
              disabled={disabled}
              picked={field.id === pickedId}
              onPick={() => onPick(field.id)}
              marker={drop?.targetId === field.id ? drop.side : dropRow?.includes(field) ? drop!.side : null}
              size={row.length as RowSize}
              sizes={field.id === pickedId ? sizesFor(fields, field.id) : []}
              onSize={(size) => onChange(resizeRow(fields, field.id, size))}
              onRemove={() => onChange(removeField(fields, field.id))}
              linkMenu={(button) => linkMenu(field, button)}
            >
              {children(field)}
            </FieldShell>
          )),
        )}
      </div>
    </DndContext>
  );
}
