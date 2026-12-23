"use client";

import { getStep } from "@repo/workflows/catalog/registry";
import { tryItEvent } from "@repo/workflows/messages";
import { type SampleValue, sampleValues, type TryItValues } from "@repo/workflows/try-it";
import { Button, Input, Label, Popover, PopoverContent, PopoverTrigger, Switch } from "@repo/ui";
import { FlaskConical } from "lucide-react";
import { useMemo, useState } from "react";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { OptionPicker } from "./settings/option-picker";

/** Stands in for the streamer in the form; the server puts their real account in (tryItEvent). */
const YOU = { id: "0", login: "you", name: "You" };

type TryItButtonProps = {
  disabled: boolean;
  onRun(values: TryItValues): void;
};

function SampleInput({ field, value, onChange }: { field: SampleValue; value: SampleValue["value"]; onChange(value: SampleValue["value"]): void }) {
  const id = `try-${field.key}`;
  if (field.type === "boolean") return <Switch id={id} checked={value === true} onCheckedChange={onChange} />;
  if (field.options) return <OptionPicker id={id} value={String(value)} options={field.options} onChange={onChange} />;
  return (
    <Input
      id={id}
      type={field.type === "number" ? "number" : "text"}
      maxLength={200}
      placeholder={field.type === "number" ? String(field.value) : undefined}
      value={String(value)}
      onChange={(e) => onChange(field.type === "number" && e.target.value !== "" ? Number(e.target.value) : e.target.value)}
    />
  );
}

/**
 * Try it, with the trigger's sample values shown first so the streamer can
 * change them (a tier 3 gift, a 100-viewer raid) before it runs. Only the
 * values they changed are sent; "You" means their own Twitch account.
 */
export function TryItButton({ disabled, onRun }: TryItButtonProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const [open, setOpen] = useState(false);
  const [edits, setEdits] = useState<TryItValues>({});

  const fields = useMemo(() => {
    const node = definition.nodes.find((n) => getStep(n.type)?.kind === "trigger");
    const trigger = node ? getStep(node.type) : undefined;
    if (!node || trigger?.kind !== "trigger") return [];
    return sampleValues(trigger, tryItEvent(trigger.sample, node.config, YOU));
  }, [definition]);

  const run = () => {
    const changed = Object.fromEntries(
      Object.entries(edits).filter(([key, value]) => {
        const field = fields.find((f) => f.key === key);
        // An emptied number box runs with the sample value, not with 0.
        return field && value !== field.value && !(field.type === "number" && (value === "" || !Number.isFinite(value)));
      }),
    );
    setOpen(false);
    onRun(changed);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setEdits({});
      }}
    >
      <PopoverTrigger asChild>
        <Button type="button" variant="outline" disabled={disabled}>
          <FlaskConical className="h-4 w-4" /> Try it
        </Button>
      </PopoverTrigger>
      {/* No taller than the room under the button: the values scroll, Run stays in sight. */}
      <PopoverContent align="end" className="flex max-h-(--radix-popover-content-available-height) w-80 flex-col gap-3" collisionPadding={8}>
        {/* The padding keeps a box's focus ring from being cut off. */}
        <div className="-m-1 min-h-0 space-y-3 overflow-y-auto p-1">
          <div className="space-y-1">
            <p className="text-sm font-medium">Try it with these values</p>
            <p className="text-muted-foreground text-xs">Change any of them to test a path. "You" is your own Twitch account; type a name to use that real Twitch account. Actions are real, chat messages are tagged [test].</p>
          </div>
          {fields.map((field) => (
            <div key={field.key} className="space-y-1">
              <Label htmlFor={`try-${field.key}`} className="text-xs">
                {field.label}
              </Label>
              <SampleInput field={field} value={edits[field.key] ?? field.value} onChange={(value) => setEdits((e) => ({ ...e, [field.key]: value }))} />
            </div>
          ))}
        </div>
        <Button type="button" className="w-full shrink-0" onClick={run}>
          Run
        </Button>
      </PopoverContent>
    </Popover>
  );
}
