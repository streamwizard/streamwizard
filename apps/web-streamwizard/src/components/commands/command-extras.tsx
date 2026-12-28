"use client";

import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Input, Label } from "@repo/ui";
import { COMMAND_LIMITS, type CommandSettings } from "@repo/commands/schema";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { ChevronDown } from "lucide-react";
import { useState } from "react";
import { CooldownField } from "@/components/shared/fields/cooldown-field";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import type { CommandDraft, DraftErrors } from "@/lib/commands/draft";
import { CountsField } from "./counts-field";
import { FieldError } from "./field-error";

const WHEN = [
  { value: "always", label: "Always" },
  { value: "live", label: "Only while you're live" },
  { value: "offline", label: "Only while you're offline" },
];

type CommandExtrasProps = {
  id: string;
  draft: CommandDraft;
  errors: DraftErrors;
  values: KnownValues;
  hasDiscord: boolean;
  onChange(patch: Partial<CommandDraft>): void;
  onNewValue(key: string): void;
};

/** What most commands do without: other names, counting, cooldown, when it works. Open when something in it is wrong. */
export function CommandExtras({ id, draft, errors, values, hasDiscord, onChange, onNewValue }: CommandExtrasProps) {
  const [opened, setOpened] = useState(draft.otherNames !== "" || draft.counts !== null || draft.activeWhen !== "always");
  const open = opened || Boolean(errors.otherNames ?? errors.counts ?? errors.description);
  return (
    <Collapsible open={open} onOpenChange={setOpened}>
      <CollapsibleTrigger asChild>
        <Button type="button" variant="ghost" className="-ml-3 h-11 md:h-9">
          <ChevronDown className={open ? "rotate-180" : ""} aria-hidden />
          More: counting, cooldown, other names
        </Button>
      </CollapsibleTrigger>
      <CollapsibleContent className="space-y-6 pt-4">
        <div className="space-y-1.5">
          <CountsField id={`${id}-counts`} value={draft.counts} values={values} onChange={(counts) => onChange({ counts })} onNewValue={onNewValue} />
          <FieldError>{errors.counts}</FieldError>
        </div>
        <div className="space-y-1.5">
          <h3 className="text-sm font-medium">Wait before it works again</h3>
          <CooldownField id={`${id}-cooldown`} value={draft.cooldown} onChange={(cooldown) => onChange({ cooldown })} />
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-others`}>Other names</Label>
          <Input
            id={`${id}-others`}
            className="h-11 md:h-9"
            value={draft.otherNames}
            placeholder="Like !links, !insta"
            autoComplete="off"
            autoCapitalize="none"
            onChange={(e) => onChange({ otherNames: e.target.value })}
          />
          <FieldError>{errors.otherNames}</FieldError>
        </div>
        <div className="space-y-1.5">
          <Label htmlFor={`${id}-when`}>When it works</Label>
          <OptionPicker
            id={`${id}-when`}
            className="h-11 md:h-9"
            value={draft.activeWhen}
            options={WHEN}
            onChange={(activeWhen) => onChange({ activeWhen: activeWhen as CommandSettings["activeWhen"] })}
          />
        </div>
        {hasDiscord && (
          <div className="space-y-1.5">
            <Label htmlFor={`${id}-description`}>What Discord says about it</Label>
            <Input
              id={`${id}-description`}
              className="h-11 md:h-9"
              value={draft.description}
              maxLength={COMMAND_LIMITS.description}
              placeholder="Shows my socials"
              autoComplete="off"
              onChange={(e) => onChange({ description: e.target.value })}
            />
            <FieldError>{errors.description}</FieldError>
          </div>
        )}
      </CollapsibleContent>
    </Collapsible>
  );
}
