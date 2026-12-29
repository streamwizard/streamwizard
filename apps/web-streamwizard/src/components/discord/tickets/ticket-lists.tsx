"use client";

import { useState } from "react";
import { ArrowUpDown } from "lucide-react";
import { Button } from "@repo/ui";
import { emojiForDisplay } from "@repo/schemas/discord-emoji";
import type { LimitUsage } from "@repo/supabase/queries/discord/servers/limits";
import { TICKET_ACTIVE_LIMIT } from "@repo/supabase/queries/tickets/config";
import { isFull, UsageHeading } from "@/components/discord/parts/usage-heading";
import { ChannelName } from "@/components/discord/rooms/channel-name";
import { AddRow, EditableRow } from "@/components/discord/rooms/editable-row";
import { openingWarnings } from "@/lib/discord/tickets/role-warnings";
import type { PanelRow, SubjectRow } from "@/server/discord/tickets/page-data";
import { PanelForm, type PanelSubject } from "./panel-form";
import { RoleWarnings } from "./role-warnings";
import { SubjectForm } from "./subject-form";
import type { TeamSettings } from "./subject-options";
import { SubjectOrder } from "./subject-order";

interface PanelsProps {
  guildId: string;
  panels: readonly PanelRow[];
  subjects: readonly SubjectRow[];
  usage: LimitUsage;
}

/** The messages people open a ticket with. */
export function Panels({ guildId, panels, subjects, usage }: PanelsProps) {
  const choices: PanelSubject[] = subjects.map(({ id, saved: { name, emoji, enabled } }) => ({ id, name, emoji: emoji || null, enabled }));
  return (
    <section className="space-y-3">
      <UsageHeading usage={usage} full="You're using all the panels of your plan. Delete one to make room for a new one.">
        Panels
      </UsageHeading>
      {panels.length === 0 && (
        <p className="text-muted-foreground text-sm" data-record="true">
          No panel yet. A panel is the message with the button that opens a ticket.
        </p>
      )}
      {panels.map((panel) => (
        <EditableRow
          key={panel.id}
          title={panel.saved.name}
          detail={
            panel.posted && panel.saved.channelId ? (
              <>
                In <ChannelName channelId={panel.saved.channelId} />
              </>
            ) : (
              "Not in Discord. Open it, pick a channel and post it."
            )
          }
          problems={panel.problems}
        >
          <PanelForm guildId={guildId} panel={panel} subjects={choices} />
        </EditableRow>
      ))}
      <AddRow label="Add a panel" full={isFull(usage)}>
        {(close) => <PanelForm guildId={guildId} panel={null} subjects={choices} onDone={close} />}
      </AddRow>
    </section>
  );
}

function subjectDetail({ saved: { enabled, questions }, onPanel }: SubjectRow): string {
  if (!enabled) return "Switched off, so nobody can pick it.";
  const asks = questions.length === 0 ? "No questions" : questions.length === 1 ? "1 question" : `${questions.length} questions`;
  return onPanel ? asks : `${asks}. No panel offers it yet.`;
}

interface SubjectsProps {
  guildId: string;
  subjects: readonly SubjectRow[];
  team: TeamSettings;
}

/** What a ticket can be about. */
export function Subjects({ guildId, subjects, team }: SubjectsProps) {
  const [ordering, setOrdering] = useState(false);
  return (
    <section className="space-y-3">
      <div className="flex flex-wrap items-end justify-between gap-2">
        <div className="space-y-1">
          <h2 className="text-lg font-semibold">Subjects</h2>
          <p className="text-muted-foreground text-sm">What a ticket can be about. People pick one, and answer its questions.</p>
        </div>
        {subjects.length > 1 && !ordering && (
          <Button type="button" variant="ghost" size="sm" className="h-11 md:h-8" onClick={() => setOrdering(true)}>
            <ArrowUpDown aria-hidden />
            Change order
          </Button>
        )}
      </div>
      {ordering && (
        <SubjectOrder guildId={guildId} subjects={subjects.map(({ id, saved: { name, emoji } }) => ({ id, name, emoji }))} onDone={() => setOrdering(false)} />
      )}
      {subjects.length === 0 && (
        <p className="text-muted-foreground text-sm" data-record="true">
          Nothing yet. Add at least one, or nobody can open a ticket.
        </p>
      )}
      {subjects.map((subject) => (
        <EditableRow
          key={subject.id}
          title={[emojiForDisplay(subject.saved.emoji), subject.saved.name].filter(Boolean).join(" ")}
          detail={
            <>
              {subjectDetail(subject)}
              <RoleWarnings find={(now) => openingWarnings({ required: subject.saved.requiredRoleIds, blocked: team.blockedRoleIds }, now)} />
            </>
          }
          problems={subject.problems}
        >
          <SubjectForm guildId={guildId} subject={subject} team={team} />
        </EditableRow>
      ))}
      <AddRow label="Add a subject" full={subjects.length >= TICKET_ACTIVE_LIMIT}>
        {(close) => <SubjectForm guildId={guildId} subject={null} team={team} onDone={close} />}
      </AddRow>
    </section>
  );
}
