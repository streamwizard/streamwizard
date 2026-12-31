"use client";

import { useMemo } from "react";
import { BellOff } from "lucide-react";
import { validateLeave } from "@repo/discord-message/welcome";
import { saveDiscordLeave, testDiscordLeave } from "@/actions/discord/welcome";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { DEFAULT_LEAVE, LEAVE_PRESETS, LEAVE_TEMPLATES, leaveVariables, longLeaveIssues } from "@/lib/discord/welcome/leave";
import { MemberMessageForm, type MemberMessageKind, type MemberMessageProps } from "./member-message-form";
import type { MessageNotesProps } from "./message-notes";

/** What the builder can't show: who gets no message, and what a long name does to it. */
function LeaveNotes({ message, serverName }: MessageNotesProps) {
  const issues = useMemo(() => longLeaveIssues(message, serverName), [message, serverName]);
  return (
    <div className="text-muted-foreground space-y-2 text-sm">
      <ProblemList problems={[...new Set(issues.map((issue) => issue.message))]} />
      <div className="flex items-start gap-2.5">
        <BellOff aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 flex-1" data-record="true">
          Nobody gets a ping. There&apos;s no message for a bot, or for somebody you ban. Somebody you kick does get one.
        </p>
      </div>
    </div>
  );
}

const LEAVE_MESSAGE: MemberMessageKind = {
  channelName: "goodbye",
  feature: "leave",
  save: saveDiscordLeave,
  test: testDiscordLeave,
  counts: "Saved. It counts for everybody who leaves from now on.",
  start: DEFAULT_LEAVE,
  templates: LEAVE_TEMPLATES,
  presets: LEAVE_PRESETS,
  variables: leaveVariables,
  cause: (memberName, serverName) => `${memberName} leaves ${serverName}`,
  Notes: LeaveNotes,
  validate: validateLeave,
  pings: false,
};

/** What the bot posts when somebody leaves, and where. */
export const LeaveForm = (props: MemberMessageProps) => <MemberMessageForm kind={LEAVE_MESSAGE} {...props} />;
