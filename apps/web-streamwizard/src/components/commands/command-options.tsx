"use client";

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger, Button, Input, Label, RadioGroup, RadioGroupItem } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import { COMMAND_LIMITS, type CommandSettings } from "@repo/commands/schema";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import { Plus } from "lucide-react";
import type { ReactNode } from "react";
import { AudiencePeople } from "@/components/shared/fields/audience-people";
import { CooldownField } from "@/components/shared/fields/cooldown-field";
import { cooldownText, countsText, namesText, peopleText, typedName, WHEN_LABELS } from "@/lib/commands/describe";
import { answerWithCount, type CommandDraft, type DraftErrors } from "@/lib/commands/draft";
import { CountsField } from "./counts-field";
import { FieldError } from "./field-error";

export type OptionName = "counts" | "cooldown" | "otherNames" | "when" | "people" | "description";

/** The option to open when one of them is wrong. */
export const optionWithError = (errors: DraftErrors): OptionName | undefined =>
  (["counts", "otherNames", "description"] as const).find((name) => errors[name]);

function Option({ name, title, now, children }: { name: OptionName; title: string; now: string; children: ReactNode }) {
  return (
    <AccordionItem value={name}>
      <AccordionTrigger className="min-h-11 items-center px-3 py-2 hover:no-underline">
        <span className="shrink-0">{title}</span>
        <span className="text-muted-foreground ml-auto min-w-0 truncate font-normal">{now}</span>
      </AccordionTrigger>
      <AccordionContent className="space-y-3 px-3 pt-1">{children}</AccordionContent>
    </AccordionItem>
  );
}

const Help = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground text-sm">{children}</p>;

type CommandOptionsProps = {
  id: string;
  draft: CommandDraft;
  errors: DraftErrors;
  values: KnownValues;
  hasDiscord: boolean;
  opened: OptionName | "";
  onOpen(name: OptionName | ""): void;
  onChange(patch: Partial<CommandDraft>): void;
  onUpdate(change: (now: CommandDraft) => CommandDraft): void;
  onNewValue(key: string): void;
};

/** What most commands do fine without. Each row says how it is now, so nobody has to open it to know. */
export function CommandOptions({ id, draft, errors, values, hasDiscord, opened, onOpen, onChange, onUpdate, onNewValue }: CommandOptionsProps) {
  const typed = typedName(draft.name) || "command";
  const withCount = answerWithCount(draft);
  return (
    <section className="space-y-3">
      <h3 className="text-sm font-medium">
        More options <span className="text-muted-foreground font-normal">(you can skip these)</span>
      </h3>
      <Accordion type="single" collapsible value={opened} onValueChange={(name) => onOpen(name as OptionName | "")} className="rounded-lg border">
        <Option name="counts" title="Count something" now={countsText(draft.counts, values)}>
          <Help>A number goes up each time somebody uses this, like a death counter.</Help>
          <CountsField id={`${id}-counts`} value={draft.counts} values={values} onChange={(counts) => onChange({ counts })} onNewValue={onNewValue} />
          {withCount !== null && (
            <Button type="button" variant="outline" size="sm" className="h-11 md:h-8" onClick={() => onChange({ answer: withCount })}>
              <Plus aria-hidden /> Put the number in the answer
            </Button>
          )}
          <FieldError>{errors.counts}</FieldError>
        </Option>
        <Option name="cooldown" title="Cooldown" now={cooldownText(draft.cooldown)}>
          <Help>How long the bot waits before it answers again, so nobody can spam it.</Help>
          <CooldownField id={`${id}-cooldown`} value={draft.cooldown} onChange={(cooldown) => onChange({ cooldown })} />
        </Option>
        <Option name="otherNames" title="Other names" now={namesText(draft.otherNames)}>
          <Label htmlFor={`${id}-others`} className="text-muted-foreground font-normal">
            These do the same as !{typed}.
          </Label>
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
        </Option>
        <Option name="when" title="When it works" now={WHEN_LABELS[draft.activeWhen]}>
          <RadioGroup aria-label="When it works" value={draft.activeWhen} onValueChange={(when) => onChange({ activeWhen: when as CommandSettings["activeWhen"] })} className="gap-0">
            {Object.entries(WHEN_LABELS).map(([when, label]) => (
              <Label key={when} className="min-h-11 font-normal md:min-h-8">
                <RadioGroupItem value={when} />
                {label}
              </Label>
            ))}
          </RadioGroup>
        </Option>
        {draft.onTwitch && (
          <Option name="people" title="Allow or block people" now={peopleText(draft.twitchWho)}>
            <Help>By their Twitch name. This goes before who you picked above.</Help>
            <AudiencePeople audience={draft.twitchWho} onUpdate={(change) => onUpdate((now) => ({ ...now, twitchWho: change(now.twitchWho) }))} />
          </Option>
        )}
        {hasDiscord && draft.onDiscord && (
          <Option name="description" title="Text in Discord's list" now={draft.description || builtinOf(draft.builtin)?.description || `The ${typed} command`}>
            <Label htmlFor={`${id}-description`} className="text-muted-foreground font-normal">
              Discord shows this next to /{typed} when somebody types a /.
            </Label>
            <Input
              id={`${id}-description`}
              className="h-11 md:h-9"
              value={draft.description}
              maxLength={COMMAND_LIMITS.description}
              placeholder="Shows my socials"
              onChange={(e) => onChange({ description: e.target.value })}
            />
            <FieldError>{errors.description}</FieldError>
          </Option>
        )}
      </Accordion>
    </section>
  );
}
