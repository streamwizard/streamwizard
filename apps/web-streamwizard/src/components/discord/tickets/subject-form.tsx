"use client";

import { toast } from "sonner";
import { Trash2 } from "lucide-react";
import { Button, Checkbox, Input, Label } from "@repo/ui";
import { TICKET_DESCRIPTION_MAX, TICKET_NAME_MAX } from "@repo/supabase/queries/tickets/config";
import { deleteDiscordTicketSubject, saveDiscordTicketSubject } from "@/actions/discord/ticket-subjects";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { ConfirmButton } from "@/components/discord/rooms/confirm-button";
import { MoreOptions } from "@/components/discord/rooms/more-options";
import { fromSubjectDraft, NEW_SUBJECT, type SubjectDraft, toSubjectDraft } from "@/lib/discord/tickets/subject-form";
import { ticketSubjectSchema } from "@/schemas/discord/tickets";
import type { SubjectRow } from "@/server/discord/tickets/page-data";
import { tellAboutOldPanels } from "./old-panels";
import { QuestionFields } from "./question-fields";
import { SubjectOptions, type TeamSettings } from "./subject-options";

interface SubjectFormProps {
  guildId: string;
  /** Null for a new one. */
  subject: SubjectRow | null;
  team: TeamSettings;
  /** Closes the form of a new subject. */
  onDone?: () => void;
}

/** What a ticket can be about, and what the bot asks first. */
export function SubjectForm({ guildId, subject, team, onDone }: SubjectFormProps) {
  const input = (draft: SubjectDraft) => ({ guildId, ...(subject && { subjectId: subject.id }), ...fromSubjectDraft(draft) });
  const form = useSettingsForm({
    saved: subject ? toSubjectDraft(subject.saved) : NEW_SUBJECT,
    save: async (draft) => {
      const answer = await saveDiscordTicketSubject(input(draft));
      if (answer.success) {
        tellAboutOldPanels(answer.oldPanels);
        if (!answer.onPanel) toast.info("No panel offers it yet. Open a panel and choose it there, so people can pick it.", { duration: 10_000 });
      }
      return answer;
    },
    check: (draft) => ticketSubjectSchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: "Saved.",
    onSaved: onDone,
  });
  const { draft, change, pending } = form;
  const id = (field: string) => `subject-${subject?.id ?? "new"}-${field}`;

  async function remove() {
    if (!subject) return { success: false as const, error: "There is nothing to delete yet." };
    const answer = await deleteDiscordTicketSubject({ guildId, subjectId: subject.id });
    if (answer.success) tellAboutOldPanels(answer.oldPanels);
    return answer;
  }

  return (
    <SettingsFormFrame form={form}>
      <div className="space-y-5">
        <div className="grid gap-4 sm:grid-cols-[1fr_8rem]">
          <div className="space-y-2">
            <Label htmlFor={id("name")}>Name</Label>
            <Input id={id("name")} value={draft.name} maxLength={TICKET_NAME_MAX} placeholder="Giveaway prize" disabled={pending} onChange={(event) => change({ name: event.target.value })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("emoji")}>Emoji</Label>
            <Input id={id("emoji")} value={draft.emoji} maxLength={64} disabled={pending} onChange={(event) => change({ emoji: event.target.value })} />
          </div>
        </div>
        <div className="space-y-2">
          <Label htmlFor={id("description")}>Description</Label>
          <Input id={id("description")} value={draft.description} maxLength={TICKET_DESCRIPTION_MAX} disabled={pending} onChange={(event) => change({ description: event.target.value })} />
          <p className="text-muted-foreground text-xs">Stands under the name when people pick from a list.</p>
        </div>
        <QuestionFields id={id("form")} questions={draft.questions} disabled={pending} onChange={(questions) => change({ questions })} />
        <div>
          <Label className="flex min-h-11 items-center gap-3 font-normal md:min-h-8">
            <Checkbox checked={draft.enabled} disabled={pending} onCheckedChange={(on) => change({ enabled: on === true })} />
            People can pick this now
          </Label>
          <Label className="flex min-h-11 items-center gap-3 font-normal md:min-h-8">
            <Checkbox checked={draft.askRating} disabled={pending} onCheckedChange={(on) => change({ askRating: on === true })} />
            Ask for a rating when the ticket closes
          </Label>
          {draft.askRating && !team.sendCopy && (
            <p className="text-muted-foreground text-xs">The bot asks in the message with the copy, and you switched that off under &quot;How tickets close&quot;. So nobody gets asked.</p>
          )}
        </div>
        <MoreOptions>
          <SubjectOptions id={id} draft={draft} change={change} team={team} disabled={pending} />
        </MoreOptions>
        <div className="flex flex-wrap justify-end gap-2">
          {onDone && (
            <Button type="button" size="sm" variant="ghost" className="h-11 md:h-8" disabled={pending} onClick={() => form.requestLeave(onDone)}>
              Cancel
            </Button>
          )}
          {subject && (
            <ConfirmButton
              label="Delete subject"
              icon={<Trash2 aria-hidden />}
              title={`Delete ${subject.saved.name}?`}
              description="Nobody can pick it any more. Tickets about it stay open and keep their name."
              action={remove}
              done="Subject deleted."
              lostAnswer="StreamWizard didn't answer. Reload the page to see if it's gone before you try again."
              disabled={pending}
            />
          )}
        </div>
      </div>
    </SettingsFormFrame>
  );
}
