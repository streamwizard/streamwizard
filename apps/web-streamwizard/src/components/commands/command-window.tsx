"use client";

import { Button, Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, Input, Label, ToggleGroup, ToggleGroupItem } from "@repo/ui";
import { builtinOf } from "@repo/commands/builtins";
import { needsLinkFor } from "@repo/commands/schema";
import type { KnownValues } from "@repo/workflows/definition/saved-values";
import Link from "next/link";
import { type FormEvent, type ReactNode, useCallback, useId, useMemo, useState } from "react";
import { FaDiscord, FaTwitch } from "react-icons/fa";
import { toast } from "sonner";
import { saveCommand } from "@/actions/commands/commands";
import { AudienceField } from "@/components/shared/fields/audience-field";
import { TextWithValues } from "@/components/shared/fields/text-with-values";
import { rankValues } from "@/components/shared/fields/value-mention";
import { useActionTransition } from "@/hooks/use-action-transition";
import { offeredValues } from "@/lib/commands/describe";
import { type CommandDraft, type DraftErrors, fromDraft } from "@/lib/commands/draft";
import { DISCORD_HOME } from "@/lib/discord/tabs";
import type { CommandsPageData } from "@/server/commands/load";
import { CommandExample } from "./command-example";
import { CommandExtras } from "./command-extras";
import { DiscordWhoField } from "./discord-who-field";
import { FieldError } from "./field-error";

type CommandWindowProps = Pick<CommandsPageData, "bot" | "discord" | "values"> & {
  /** Null makes a new one. */
  id: string | null;
  draft: CommandDraft;
  onClose(): void;
};

/** Makes or changes one command. */
export function CommandWindow({ id: commandId, draft: start, bot, discord, values: saved, onClose }: CommandWindowProps) {
  const id = useId();
  const [draft, setDraft] = useState(start);
  const [errors, setErrors] = useState<DraftErrors>({});
  const [made, setMade] = useState<string[]>([]);
  const [pending, startTransition] = useActionTransition();
  // One made here comes in with the page's own list too, once that is loaded again.
  const values: KnownValues = useMemo(() => {
    const fresh = made.filter((name) => !saved.channel.some(({ key }) => key === name));
    return { ...saved, channel: [...saved.channel, ...fresh.map((key) => ({ key, type: "number" as const }))] };
  }, [saved, made]);

  const builtin = builtinOf(draft.builtin);
  const hasDiscord = bot === "ready" && !builtin?.twitchOnly;
  const isNew = commandId === null && !builtin;
  const name = start.name ? `!${start.name}` : "New command";
  const change = (patch: Partial<CommandDraft>) => {
    setDraft((now) => ({ ...now, ...patch }));
    setErrors({});
  };

  const save = (event: FormEvent) => {
    event.preventDefault();
    const { command, errors: found } = fromDraft(draft);
    if (!command) {
      setErrors(found);
      return;
    }
    startTransition(async () => {
      const { error } = await saveCommand({ id: commandId, command });
      if (error) {
        setErrors({ form: error });
        return;
      }
      toast.success(command.enabled ? `!${command.names[0]} is saved. Chat can use it within a minute.` : `!${command.names[0]} is saved. It's still off.`);
      onClose();
    });
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent
        className="max-h-[calc(100dvh-2rem)] overflow-y-auto sm:max-w-4xl"
        // A click beside the window doesn't throw away what was typed.
        onInteractOutside={(event) => draft !== start && event.preventDefault()}
      >
        <DialogHeader>
          <DialogTitle className="pr-6 leading-snug [overflow-wrap:anywhere]">{name}</DialogTitle>
          <DialogDescription>{builtin ? builtin.description : "Somebody types it, the bot answers."}</DialogDescription>
        </DialogHeader>
        <form onSubmit={save} className="space-y-6">
          <div className="grid grid-cols-1 gap-6 md:grid-cols-[minmax(0,1fr)_17rem]">
            <div className="space-y-6">
              <div className="space-y-1.5">
                <Label htmlFor={`${id}-name`}>Command</Label>
                <Input
                  id={`${id}-name`}
                  className="h-11 md:h-9"
                  value={draft.name}
                  placeholder="Like !socials"
                  autoComplete="off"
                  autoCapitalize="none"
                  autoFocus={isNew}
                  aria-invalid={errors.name !== undefined}
                  aria-describedby={errors.name && `${id}-name-error`}
                  onChange={(e) => change({ name: e.target.value })}
                />
                <FieldError id={`${id}-name-error`}>{errors.name}</FieldError>
              </div>

              {builtin?.fixedAnswer ? (
                <CmdHelp name={draft.name} />
              ) : (
                <AnswerField id={`${id}-answer`} draft={draft} values={values} warnAboutLink={hasDiscord && draft.onDiscord} error={errors.answer} onChange={(answer) => change({ answer })} />
              )}

              {hasDiscord && (
                <div className="space-y-1.5">
                  <Label id={`${id}-platforms`}>Works in</Label>
                  <ToggleGroup
                    type="multiple"
                    variant="outline"
                    aria-labelledby={`${id}-platforms`}
                    value={[...(draft.onTwitch ? ["twitch"] : []), ...(draft.onDiscord ? ["discord"] : [])]}
                    onValueChange={(on) => change({ onTwitch: on.includes("twitch"), onDiscord: on.includes("discord") })}
                  >
                    <ToggleGroupItem value="twitch" className="h-11 px-4 md:h-9">
                      <FaTwitch aria-hidden /> Twitch
                    </ToggleGroupItem>
                    <ToggleGroupItem value="discord" className="h-11 px-4 md:h-9">
                      <FaDiscord aria-hidden /> Discord
                    </ToggleGroupItem>
                  </ToggleGroup>
                  <FieldError>{errors.platforms}</FieldError>
                </div>
              )}
              {bot === "add" && !builtin?.twitchOnly && (
                <p className="text-muted-foreground text-sm">
                  Want it in Discord too?{" "}
                  <Link href={DISCORD_HOME} className="text-foreground underline underline-offset-4">
                    Add the bot to your server
                  </Link>
                </p>
              )}

              <div className="space-y-3">
                <h3 className="text-sm font-medium">Who can use it</h3>
                <div className={hasDiscord ? "grid grid-cols-1 gap-6 sm:grid-cols-2" : ""}>
                  {draft.onTwitch && (
                    <Who title={hasDiscord ? "On Twitch" : null}>
                      <AudienceField
                        id={`${id}-twitch`}
                        simple
                        value={draft.twitchWho}
                        onUpdate={(next) => setDraft((now) => ({ ...now, twitchWho: next(now.twitchWho) }))}
                      />
                    </Who>
                  )}
                  {hasDiscord && draft.onDiscord && (
                    <Who title="In Discord">
                      <DiscordWhoField id={`${id}-discord`} discord={discord} value={draft.discordWho} onUpdate={(next) => setDraft((now) => ({ ...now, discordWho: next(now.discordWho) }))} />
                    </Who>
                  )}
                </div>
              </div>

              <CommandExtras
                id={id}
                draft={draft}
                errors={errors}
                values={values}
                hasDiscord={hasDiscord && draft.onDiscord}
                onChange={change}
                onNewValue={(key) => setMade((keys) => [...keys, key])}
              />
            </div>
            {!builtin?.fixedAnswer && <CommandExample draft={draft} hasDiscord={hasDiscord} />}
          </div>
          <FieldError>{errors.form}</FieldError>
          <DialogFooter>
            <Button type="button" variant="ghost" className="h-11 md:h-9" onClick={onClose}>
              Cancel
            </Button>
            <Button type="submit" className="h-11 md:h-9" disabled={pending}>
              {pending ? "Saving…" : isNew ? "Make command" : "Save"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}

function Who({ title, children }: { title: string | null; children: ReactNode }) {
  return (
    <div className="space-y-3">
      {title && <h4 className="text-muted-foreground text-sm">{title}</h4>}
      {children}
    </div>
  );
}

/** What !cmd takes, because the bot picks its words itself. */
function CmdHelp({ name }: { name: string }) {
  const command = `!${name.replace(/^[!/]+/, "") || "cmd"}`;
  return (
    <div className="space-y-1 text-sm">
      <p>Your moderators type this in chat:</p>
      <p className="text-muted-foreground">{command} add !name what it says</p>
      <p className="text-muted-foreground">{command} edit !name what it says</p>
      <p className="text-muted-foreground">{command} remove !name</p>
    </div>
  );
}

type AnswerFieldProps = {
  id: string;
  draft: CommandDraft;
  values: KnownValues;
  /** It works in Discord too, where not everyone connected Twitch. */
  warnAboutLink: boolean;
  error: string | undefined;
  onChange(answer: string): void;
};

function AnswerField({ id, draft, values, warnAboutLink, error, onChange }: AnswerFieldProps) {
  const offered = useMemo(() => offeredValues(draft.builtin, values), [draft.builtin, values]);
  const labels = useMemo(() => new Map(offered.map(({ path, label }) => [path, label])), [offered]);
  const matchesFor = useCallback(
    (query: string) => {
      const best = rankValues(offered, query);
      // Grouped, with the group of the best match first.
      const sources = [...new Set(best.map(({ source }) => source))];
      return sources.flatMap((source) => best.filter((value) => value.source === source).map(({ path, label }) => ({ value: path, label, group: source })));
    },
    [offered],
  );
  const reasons = warnAboutLink ? needsLinkFor(draft) : [];
  return (
    <div className="space-y-1.5">
      <Label id={`${id}-label`} htmlFor={id}>
        Answer
      </Label>
      <TextWithValues id={id} value={draft.answer} placeholder="What the bot says" labels={labels} matchesFor={matchesFor} onChange={onChange} />
      <FieldError>{error}</FieldError>
      {reasons.length > 0 && (
        <p className="text-sm">
          In Discord this works for people who connected Twitch, because you use {reasons.map((reason) => reason.charAt(0).toLowerCase() + reason.slice(1)).join(" and ")}. Others get a button to connect.
        </p>
      )}
    </div>
  );
}
