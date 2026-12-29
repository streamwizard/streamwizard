"use client";

import { Plus } from "lucide-react";
import { createFoldoutItem, DISCORD_LIMITS, type FoldoutElement } from "@repo/discord-message";
import { Button } from "../../ui/button";
import { Switch } from "../../ui/switch";
import { Group, Note, Panel } from "./panel-parts";

interface FoldoutPanelProps {
  foldout: FoldoutElement;
  place?: string;
  disabled?: boolean;
  onChange: (patch: Pick<FoldoutElement, "items">) => void;
}

/** What can be changed about a fold-out, apart from its words. */
export function FoldoutPanel({ foldout: { items }, place, disabled, onChange }: FoldoutPanelProps) {
  return (
    <Panel title="Fold-out" place={place} disabled={disabled}>
      <Note>Click the words in the message to change them.</Note>
      {items.length > 0 && (
        <Group label="Open when the message arrives" className="flex-col gap-0">
          {items.map((item) => (
            <label key={item.id} className="flex min-h-11 cursor-pointer items-center justify-between gap-3 text-sm md:min-h-10">
              <span className="min-w-0 truncate">{item.label.trim() || "Untitled part"}</span>
              <Switch checked={item.expanded} onCheckedChange={(expanded) => onChange({ items: items.map((other) => (other.id === item.id ? { ...other, expanded } : other)) })} />
            </label>
          ))}
        </Group>
      )}
      {items.length < DISCORD_LIMITS.foldoutItems ? (
        <Button variant="outline" size="sm" onClick={() => onChange({ items: [...items, createFoldoutItem()] })}>
          <Plus /> Add a part
        </Button>
      ) : (
        <Note>Discord allows {DISCORD_LIMITS.foldoutItems} parts.</Note>
      )}
    </Panel>
  );
}
