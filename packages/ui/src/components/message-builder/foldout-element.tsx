"use client";

import { useId, useState } from "react";
import { DndContext, KeyboardSensor, PointerSensor, closestCenter, useSensor, useSensors, type DragEndEvent } from "@dnd-kit/core";
import { restrictToParentElement, restrictToVerticalAxis } from "@dnd-kit/modifiers";
import { SortableContext, sortableKeyboardCoordinates, verticalListSortingStrategy } from "@dnd-kit/sortable";
import { ListPlus } from "lucide-react";
import {
  DISCORD_LIMITS,
  createFoldoutItem,
  moveById,
  type FoldoutElement as Foldout,
  type FoldoutItem,
  type VariableDefinition,
} from "@repo/discord-message";
import { cn } from "../../lib/utils";
import { DISCORD } from "./discord-styles";
import { TOOLS } from "./element-shell";
import { FoldoutPart, type PartText } from "./foldout-part";
import { TextTools, useTextTools } from "./text-tools";
import { ToolbarButton } from "./toolbar-button";

interface FoldoutElementProps {
  foldout: Foldout;
  variables: VariableDefinition[];
  disabled?: boolean;
  onChange: (patch: Partial<Omit<Foldout, "id" | "type">>) => void;
}

/** Which text of which part the caret was last in. */
interface Target {
  itemId: string;
  side: PartText;
}

/** Discord shows titles and descriptions of a fold-out as plain text. */
const linksGoTo = (target: Target): Target => (target.side === "text" ? target : { itemId: target.itemId, side: "text" });

/** Parts that fold out on a click, as in Discord, with every text editable in place. */
export function FoldoutElement({ foldout, variables, disabled, onChange }: FoldoutElementProps) {
  const { items } = foldout;
  // What was opened or closed here. Until then a part shows the way it arrives in Discord.
  const [toggled, setToggled] = useState<Record<string, boolean>>({});
  const [addedId, setAddedId] = useState<string | null>(null);
  const setOpen = (id: string, open: boolean) => setToggled((current) => ({ ...current, [id]: open }));
  const isOpen = (item: FoldoutItem) => toggled[item.id] ?? item.expanded;

  const setItem = (id: string, patch: Partial<Omit<FoldoutItem, "id">>) =>
    onChange({ items: items.map((item) => (item.id === id ? { ...item, ...patch } : item)) });

  const tools = useTextTools<Target>({
    read: ({ itemId, side }) => items.find((item) => item.id === itemId)?.[side] ?? null,
    write: ({ itemId, side }, value) => {
      setItem(itemId, { [side]: value });
      if (side === "text") setOpen(itemId, true);
    },
    linksGoTo,
    main: { itemId: (items.find(isOpen) ?? items[0])?.id ?? "", side: "text" },
  });

  const full = items.length >= DISCORD_LIMITS.foldoutItems;
  const add = () => {
    const item = createFoldoutItem();
    onChange({ items: [...items, item] });
    setOpen(item.id, true);
    setAddedId(item.id);
  };

  // Without a fixed id dnd-kit numbers its aria-describedby per render, which differs between server and client.
  const dndId = useId();
  const sensors = useSensors(
    // A few pixels of slack, so a click on the handle isn't a drag.
    useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
    useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
  );
  const onDragEnd = ({ active, over }: DragEndEvent) => {
    if (over && active.id !== over.id) onChange({ items: moveById(items, String(active.id), String(over.id)) });
  };

  return (
    <div
      className="relative max-w-[520px] rounded-lg border text-sm"
      style={{ backgroundColor: DISCORD.embed, borderColor: DISCORD.line, color: DISCORD.text }}
    >
      <div className={cn("px-3 pt-2 sm:pointer-fine:p-0", TOOLS)}>
        <TextTools tools={tools} variables={variables} disabled={disabled} />
        <ToolbarButton label={full ? `Discord allows ${DISCORD_LIMITS.foldoutItems} parts` : "Add a part"} disabled={disabled || full} onClick={add}>
          <ListPlus />
        </ToolbarButton>
      </div>

      <DndContext id={dndId} sensors={sensors} collisionDetection={closestCenter} modifiers={[restrictToVerticalAxis, restrictToParentElement]} onDragEnd={onDragEnd}>
        <SortableContext items={items.map((item) => item.id)} strategy={verticalListSortingStrategy}>
          <div className="px-4">
            {items.map((item) => (
              <FoldoutPart
                key={item.id}
                item={item}
                open={isOpen(item)}
                startEditing={item.id === addedId}
                sortable={items.length > 1}
                variables={variables}
                disabled={disabled}
                onOpenChange={(open) => setOpen(item.id, open)}
                onChange={(patch) => setItem(item.id, patch)}
                onRemove={() => onChange({ items: items.filter((other) => other.id !== item.id) })}
                onCaret={(side, caret) => tools.remember({ itemId: item.id, side })(caret)}
                onLinkShortcut={tools.openLink}
              />
            ))}
          </div>
        </SortableContext>
      </DndContext>

      {items.length === 0 && (
        <p className="px-4 py-3" style={{ color: DISCORD.muted }}>
          No parts yet. Add one with the button above.
        </p>
      )}
    </div>
  );
}
