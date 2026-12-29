"use client";

import { useMemo } from "react";
import { Info } from "lucide-react";
import { validateBoost } from "@repo/discord-message/welcome";
import { saveDiscordBoost, testDiscordBoost } from "@/actions/discord/welcome";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { BOOST_PRESETS, BOOST_TEMPLATES, boostVariables, DEFAULT_BOOST, longBoostIssues } from "@/lib/discord/welcome/boost";
import { MemberMessageForm, type MemberMessageKind, type MemberMessageProps } from "./member-message-form";
import { type MessageNotesProps, PingNote } from "./message-notes";

/** What the builder can't show: the ping, a long name, and which boosts we hear about. */
function BoostNotes({ message, serverName, onChange }: MessageNotesProps) {
  const issues = useMemo(() => longBoostIssues(message, serverName), [message, serverName]);
  return (
    <div className="text-muted-foreground space-y-2 text-sm">
      <ProblemList problems={[...new Set(issues.map((issue) => issue.message))]} />
      <PingNote message={message} onChange={onChange} />
      <div className="flex items-start gap-2.5">
        <Info aria-hidden className="mt-0.5 size-4 shrink-0" />
        <p className="min-w-0 flex-1" data-record="true">
          Discord also posts its own message for each boost. Leave that on: a second boost by the same person is only in there, so without it the bot thanks them once.
        </p>
      </div>
    </div>
  );
}

const BOOST_MESSAGE: MemberMessageKind = {
  channelName: "boosts",
  feature: "boost",
  save: saveDiscordBoost,
  test: testDiscordBoost,
  counts: "Saved. It counts for every boost from now on.",
  start: DEFAULT_BOOST,
  templates: BOOST_TEMPLATES,
  presets: BOOST_PRESETS,
  variables: boostVariables,
  cause: (memberName, serverName) => `${memberName} boosts ${serverName}`,
  Notes: BoostNotes,
  validate: validateBoost,
  pings: true,
};

/** What the bot posts when somebody boosts, and where. */
export const BoostForm = (props: MemberMessageProps) => <MemberMessageForm kind={BOOST_MESSAGE} {...props} />;
