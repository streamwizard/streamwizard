"use client";

import { saveDiscordWelcome, testDiscordWelcome } from "@/actions/discord/welcome";
import { DEFAULT_WELCOME, WELCOME_PRESETS, welcomeVariables } from "@/lib/discord/welcome/message";
import { WELCOME_TEMPLATES } from "@/lib/discord/welcome/templates";
import { MemberMessageForm, type MemberMessageKind, type MemberMessageProps } from "./member-message-form";
import { MessageNotes } from "./message-notes";

const JOIN_MESSAGE: MemberMessageKind = {
  channelName: "welcome",
  feature: "welcome",
  save: saveDiscordWelcome,
  test: testDiscordWelcome,
  counts: "Saved. It counts for everybody who joins from now on.",
  start: DEFAULT_WELCOME,
  templates: WELCOME_TEMPLATES,
  presets: WELCOME_PRESETS,
  variables: welcomeVariables,
  cause: (memberName, serverName) => `${memberName} joins ${serverName}`,
  Notes: MessageNotes,
};

/** What the bot posts when somebody joins, and where. */
export const WelcomeForm = (props: MemberMessageProps) => <MemberMessageForm kind={JOIN_MESSAGE} {...props} />;
