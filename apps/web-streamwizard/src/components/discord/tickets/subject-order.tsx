"use client";

import { ArrowDown, ArrowUp } from "lucide-react";
import { emojiForDisplay } from "@repo/schemas/discord-emoji";
import { Button, Card } from "@repo/ui";
import { SortableList } from "@repo/ui/components/sortable-list";
import { reorderDiscordTicketSubjects } from "@/actions/discord/ticket-subjects";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { tellAboutOldPanels } from "./old-panels";

interface SubjectOrderProps {
  guildId: string;
  subjects: readonly { id: string; name: string; emoji: string }[];
  /** Goes back to the list. */
  onDone(): void;
}

/** The order people see the subjects in, on a panel and in its list. */
export function SubjectOrder({ guildId, subjects, onDone }: SubjectOrderProps) {
  const form = useSettingsForm({
    saved: { subjectIds: subjects.map(({ id }) => id) },
    save: async (draft) => {
      const answer = await reorderDiscordTicketSubjects({ guildId, ...draft });
      if (answer.success) tellAboutOldPanels(answer.oldPanels);
      return answer;
    },
    done: "Saved. People see them in this order.",
    onSaved: onDone,
  });
  const { draft, change, pending } = form;
  const rows = draft.subjectIds.flatMap((id) => subjects.find((subject) => subject.id === id) ?? []);

  return (
    <Card className="gap-3 p-4">
      <SettingsFormFrame form={form}>
        <SortableList id="subject-order" items={rows} disabled={pending} itemLabel={({ name }) => name} onReorder={(next) => change({ subjectIds: next.map(({ id }) => id) })}>
          {({ name, emoji }, { up, down }) => (
            <div className="flex items-center gap-1">
              <p className="min-w-0 flex-1 text-sm break-words">{[emojiForDisplay(emoji), name].filter(Boolean).join(" ")}</p>
              <Button type="button" variant="ghost" size="icon" className="size-11 md:size-8" disabled={!up} aria-label={`Move ${name} up`} onClick={up}>
                <ArrowUp aria-hidden />
              </Button>
              <Button type="button" variant="ghost" size="icon" className="size-11 md:size-8" disabled={!down} aria-label={`Move ${name} down`} onClick={down}>
                <ArrowDown aria-hidden />
              </Button>
            </div>
          )}
        </SortableList>
        <div className="flex justify-end">
          <Button type="button" size="sm" variant="ghost" className="h-11 md:h-8" disabled={pending} onClick={() => form.requestLeave(onDone)}>
            Close
          </Button>
        </div>
      </SettingsFormFrame>
    </Card>
  );
}
