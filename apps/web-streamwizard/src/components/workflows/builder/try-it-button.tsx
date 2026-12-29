"use client";

import { getStep } from "@repo/workflows/catalog/registry";
import { tryItEvent } from "@repo/workflows/messages";
import { type SampleValue, sampleValues, type TryItValues } from "@repo/workflows/try-it";
import { Button, Input, Label, Popover, PopoverContent, PopoverTrigger, Switch } from "@repo/ui";
import { FlaskConical } from "lucide-react";
import { useMemo, useState } from "react";
import { TEST_CHANNEL, testNeedsChannel } from "@/lib/workflows/try-it-channel";
import { useWorkflowBuilderStore } from "@/stores/workflow-builder-store";
import { DiscordListField, Notice } from "./settings/discord-pickers";
import { OptionPicker } from "@/components/shared/fields/option-picker";

/** Stands in for the streamer in the form; the server puts their real accounts in (tryItEvent). */
const YOU = { id: "0", login: "you", name: "You" };
const YOU_IN_DISCORD = { server: { id: "0", name: "" }, member: YOU, channel: null };

/** Who does it in the test, and what is real. */
function helpText(inDiscord: boolean, fields: readonly SampleValue[]): string {
  const change = fields.length > 0 ? "Change any of them to test a path. " : "";
  if (!inDiscord) return `${change}"You" is your own Twitch account; type a name to use that real Twitch account. Actions are real, messages are tagged [test].`;
  const linked = fields.some((field) => field.key === "user.name") ? " Type a Twitch name to use that real account." : "";
  return `${change}It runs as if you did it, with your own Discord account.${linked} Actions are real, messages are tagged [test] and ping nobody.`;
}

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
 * values they changed are sent; "You" means their own account.
 */
export function TryItButton({ disabled, onRun }: TryItButtonProps) {
  const definition = useWorkflowBuilderStore((s) => s.definition);
  const [open, setOpen] = useState(false);
  const [edits, setEdits] = useState<TryItValues>({});
  const [channel, setChannel] = useState("");
  const [askedChannel, setAskedChannel] = useState(false);

  const { fields, inDiscord } = useMemo(() => {
    const node = definition.nodes.find((n) => getStep(n.type)?.kind === "trigger");
    const trigger = node ? getStep(node.type) : undefined;
    if (!node || trigger?.kind !== "trigger") return { fields: [], inDiscord: false };
    const event = tryItEvent(trigger.sample, node.config, { ...YOU, discord: YOU_IN_DISCORD });
    // Their own server, channel and role follow from the settings, and in Discord it's always themselves.
    const own = new Set(trigger.outputs.filter((output) => output.ownAccount).map((output) => output.key));
    const fields = sampleValues(trigger, event).filter((field) => !own.has(field.key) && field.key !== "member.name");
    return { fields, inDiscord: trigger.provider === "discord" };
  }, [definition]);
  const needsChannel = useMemo(() => inDiscord && testNeedsChannel(definition), [inDiscord, definition]);

  const run = () => {
    if (needsChannel && !channel) {
      setAskedChannel(true);
      return;
    }
    const changed = Object.fromEntries(
      Object.entries(edits).filter(([key, value]) => {
        const field = fields.find((f) => f.key === key);
        // An emptied number box runs with the sample value, not with 0.
        return field && value !== field.value && !(field.type === "number" && (value === "" || !Number.isFinite(value)));
      }),
    );
    setOpen(false);
    onRun(needsChannel ? { ...changed, [TEST_CHANNEL]: channel } : changed);
  };

  return (
    <Popover
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (!next) return;
        setEdits({});
        setAskedChannel(false);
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
            <p className="text-sm font-medium">{fields.length > 0 ? "Try it with these values" : "Try it"}</p>
            <p className="text-muted-foreground text-xs">{helpText(inDiscord, fields)}</p>
          </div>
          {needsChannel && (
            <div className="space-y-1">
              <Label htmlFor="try-in-channel" className="text-xs">
                Channel it happens in
              </Label>
              <DiscordListField id="try-in-channel" kind="channel" value={channel} hasIssue={askedChannel && !channel} onChange={setChannel} />
              <Notice wrong={askedChannel && !channel}>{askedChannel && !channel ? "Pick a channel first." : "The test really posts there, so pick one where that's fine."}</Notice>
            </div>
          )}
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
