"use client";

import { Undo2, Trash2 } from "lucide-react";
import { Button, Checkbox, Input, Label, NativeSelect, NativeSelectOption } from "@repo/ui";
import { TICKET_BUTTON_LABEL_MAX, TICKET_PANEL_VARIABLES } from "@repo/discord-message";
import { deleteDiscordTicketPanel, saveDiscordTicketPanel, takeDownDiscordTicketPanel } from "@/actions/discord/ticket-panels";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { VariableText } from "@/components/discord/parts/variable-text";
import { ConfirmButton } from "@/components/discord/rooms/confirm-button";
import { MoreOptions } from "@/components/discord/rooms/more-options";
import { UnsavedChangesDialog } from "@/components/shared/unsaved-changes-dialog";
import { PANEL_LAYOUTS, PANEL_NAME_MAX, PANEL_TEXT_MAX, PANEL_TITLE_MAX } from "@/lib/discord/tickets/limits";
import { FIRST_PANEL } from "@/lib/discord/tickets/panel";
import { ticketPanelFormSchema } from "@/schemas/discord/tickets";
import type { PanelRow } from "@/server/discord/tickets/page-data";
import { PanelPreview, type PreviewSubject } from "./panel-preview";

export interface PanelSubject extends PreviewSubject {
  id: string;
  enabled: boolean;
}

interface PanelFormProps {
  guildId: string;
  /** Null for a new one. */
  panel: PanelRow | null;
  subjects: readonly PanelSubject[];
  /** Closes the form of a new panel. */
  onDone?: () => void;
}

const LOST_ANSWER = "StreamWizard didn't answer. Look in Discord and reload the page before you try again.";

/** One panel: the message with the button. Saving it also posts it, or changes the one that is there. */
export function PanelForm({ guildId, panel, subjects, onDone }: PanelFormProps) {
  const saved: PanelRow["saved"] = panel?.saved ?? {
    name: "",
    ...FIRST_PANEL,
    buttonEmoji: FIRST_PANEL.buttonEmoji ?? "",
    subjectIds: subjects.filter(({ enabled }) => enabled).map(({ id }) => id),
    channelId: null,
  };
  const input = (draft: PanelRow["saved"]) => ({ guildId, ...(panel && { panelId: panel.id }), ...draft, channelId: draft.channelId ?? "" });
  const form = useSettingsForm({
    saved,
    save: async (draft) => {
      const answer = await saveDiscordTicketPanel(input(draft));
      if (!answer.success || !answer.notPosted) return answer;
      // It is in the list now, and saving this form again would make a second one.
      onDone?.();
      return { success: false, error: `Saved, but ${panel?.posted ? "Discord still has the old one" : "it isn't in Discord yet"}. ${answer.notPosted}` };
    },
    check: (draft) => ticketPanelFormSchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: panel?.posted ? "Saved, and the panel in Discord is up to date." : "Saved, and the panel is in your channel.",
    onSaved: onDone,
  });
  const { draft, change, pending } = form;
  const id = (field: string) => `panel-${panel?.id ?? "new"}-${field}`;
  const offered = subjects.filter((subject) => subject.enabled && draft.subjectIds.includes(subject.id));

  return (
    <div className="space-y-5">
      <div className="space-y-2">
        <Label htmlFor={id("name")}>Name</Label>
        <Input id={id("name")} value={draft.name} maxLength={PANEL_NAME_MAX} placeholder="Business questions" disabled={pending} onChange={(event) => change({ name: event.target.value })} />
        <p className="text-muted-foreground text-xs">Only you see it, in this list.</p>
      </div>
      <div className="space-y-2">
        <Label htmlFor={id("channel")}>Channel</Label>
        <ChannelPicker id={id("channel")} value={draft.channelId} disabled={pending} onChange={(channelId) => change({ channelId })} />
      </div>
      <div className="space-y-2">
        <Label htmlFor={id("title")}>Title</Label>
        <Input id={id("title")} value={draft.title} maxLength={PANEL_TITLE_MAX} disabled={pending} onChange={(event) => change({ title: event.target.value })} />
      </div>
      <VariableText id={id("text")} label="Text" value={draft.text} onChange={(text) => change({ text })} variables={TICKET_PANEL_VARIABLES} max={PANEL_TEXT_MAX} disabled={pending} />
      <fieldset className="space-y-2" disabled={pending}>
        <legend className="text-sm font-medium">What people can pick</legend>
        {subjects.map(({ id: subjectId, name, enabled }) => (
          <Label key={subjectId} className="flex min-h-11 items-center gap-3 font-normal md:min-h-8">
            <Checkbox
              checked={draft.subjectIds.includes(subjectId)}
              onCheckedChange={(on) => change({ subjectIds: on === true ? [...draft.subjectIds, subjectId] : draft.subjectIds.filter((other) => other !== subjectId) })}
            />
            <span className="min-w-0 break-words">
              {name}
              {!enabled && <span className="text-muted-foreground">, switched off below</span>}
            </span>
          </Label>
        ))}
      </fieldset>
      <MoreOptions>
        <div className="space-y-2">
          <Label htmlFor={id("layout")}>How people pick</Label>
          <NativeSelect id={id("layout")} value={draft.layout} disabled={pending} onChange={(event) => change({ layout: PANEL_LAYOUTS.find(({ value }) => value === event.target.value)?.value ?? "button" })}>
            {PANEL_LAYOUTS.map(({ value, label }) => (
              <NativeSelectOption key={value} value={value}>
                {label}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        {draft.layout === "button" && (
          <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
            <div className="space-y-2">
              <Label htmlFor={id("button")}>Text on the button</Label>
              <Input id={id("button")} value={draft.buttonLabel} maxLength={TICKET_BUTTON_LABEL_MAX} disabled={pending} onChange={(event) => change({ buttonLabel: event.target.value })} />
            </div>
            <div className="space-y-2">
              <Label htmlFor={id("emoji")}>Emoji</Label>
              <Input id={id("emoji")} value={draft.buttonEmoji} maxLength={64} disabled={pending} onChange={(event) => change({ buttonEmoji: event.target.value })} />
            </div>
          </div>
        )}
      </MoreOptions>
      <PanelPreview panel={draft} subjects={offered} />
      <div className="flex flex-wrap items-center gap-2 border-t pt-4">
        <Button type="button" size="sm" className="h-11 md:h-8" disabled={pending} onClick={form.save}>
          {pending ? "Saving…" : panel?.posted ? "Save and update in Discord" : "Save and post"}
        </Button>
        {onDone ? (
          <Button type="button" size="sm" variant="ghost" className="h-11 md:h-8" disabled={pending} onClick={() => form.requestLeave(onDone)}>
            Cancel
          </Button>
        ) : (
          form.dirty && (
            <Button type="button" size="sm" variant="ghost" className="h-11 md:h-8" disabled={pending} onClick={form.reset}>
              Discard
            </Button>
          )
        )}
        {panel && (
          <div className="ml-auto flex flex-wrap gap-2">
            {panel.posted && (
              <ConfirmButton
                label="Take it away"
                icon={<Undo2 aria-hidden />}
                title="Take this panel out of Discord?"
                description="The message goes, so nobody can open a ticket with it. The panel stays here, and you can post it again. Open tickets stay open."
                action={() => takeDownDiscordTicketPanel({ guildId, panelId: panel.id })}
                done="The panel is out of Discord."
                lostAnswer={LOST_ANSWER}
                disabled={pending}
              />
            )}
            <ConfirmButton
              label="Delete panel"
              icon={<Trash2 aria-hidden />}
              title="Delete this panel?"
              description="It goes away here and in Discord. Open tickets stay open."
              action={() => deleteDiscordTicketPanel({ guildId, panelId: panel.id })}
              done="Panel deleted."
              lostAnswer={LOST_ANSWER}
              disabled={pending}
            />
          </div>
        )}
      </div>
      <UnsavedChangesDialog {...form.leaveDialog} />
    </div>
  );
}
