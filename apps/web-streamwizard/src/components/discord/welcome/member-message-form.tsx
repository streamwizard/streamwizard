"use client";

import type { ComponentType } from "react";
import type { BuiltMessage, ElementPreset, MessageIssue, VariableDefinition } from "@repo/discord-message";
import { Label } from "@repo/ui/components/ui/label";
import type { saveDiscordWelcome, testDiscordWelcome } from "@/actions/discord/welcome";
import { DesignBuilder } from "@/components/discord/messages/design-builder";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { type ExampleMember, WELCOME_MAX_ELEMENTS, WUMPUS, welcomePictures } from "@/lib/discord/welcome/message";
import type { MemberTemplate } from "@/lib/discord/welcome/templates";
import type { DiscordMemberMessageForm } from "@/schemas/discord/welcome";
import type { MessageNotesProps } from "./message-notes";
import { MoreTexts } from "./more-texts";
import { SendTest } from "./send-test";

/** No buttons that do something: the bot has none on these messages. */
const LINKS_ONLY = { actions: [] };

/** What a message about one member differs in from another. */
export interface MemberMessageKind {
  /** What a channel made for it is called at first. */
  channelName: string;
  feature: "welcome" | "leave" | "boost";
  save: typeof saveDiscordWelcome;
  test: typeof testDiscordWelcome;
  /** After saving, when it is on. */
  counts: string;
  start: BuiltMessage;
  templates: readonly MemberTemplate[];
  presets: ElementPreset[];
  variables(serverName: string, member: ExampleMember): VariableDefinition[];
  /** What happened in the preview: "Mia joins Cozy corner". */
  cause(memberName: string, serverName: string): string;
  Notes: ComponentType<MessageNotesProps>;
  /** What is wrong with it, also with a long name filled in. */
  validate(message: BuiltMessage, serverName: string): MessageIssue[];
  /** Whether their name in the text pings them. */
  pings: boolean;
}

export interface MemberMessageProps {
  guildId: string;
  serverName: string;
  /** The address of the server's icon. */
  serverIcon: string | null;
  /** Who the preview is about: the streamer. Null when Discord didn't say who that is. */
  member: ExampleMember | null;
  saved: DiscordMemberMessageForm;
  /** The message is switched on. */
  isOn: boolean;
  /** No channel was ever picked, so saving one also switches it on. */
  switchesOn: boolean;
  /** A message and a channel are saved, so the bot has something to post. */
  canTest: boolean;
  /** Whether they can put their own pictures on a banner. */
  uploads: boolean;
}

/** What the bot posts about one member, and where. */
export function MemberMessageForm({ kind, guildId, serverName, serverIcon, member, saved, isOn, switchesOn, canTest, uploads }: MemberMessageProps & { kind: MemberMessageKind }) {
  const form = useSettingsForm<DiscordMemberMessageForm>({
    saved,
    save: (draft) => kind.save({ guildId, ...draft }),
    done: ({ channelId }) => {
      if (!channelId) return "Saved. Nothing happens yet: pick a channel when you're ready.";
      return isOn || switchesOn ? kind.counts : "Saved. Nothing happens yet: switch the message on when you're ready.";
    },
  });
  const { draft, change } = form;
  const about = member ?? WUMPUS;
  const variables = kind.variables(serverName, about);
  const pictures = welcomePictures(serverIcon, about);

  return (
    <SettingsFormFrame
      form={form}
      saveLabel={switchesOn && draft.channelId ? "Save and switch on" : undefined}
      actions={<SendTest guildId={guildId} test={kind.test} channelId={draft.channelId} canTest={canTest} switchesOn={switchesOn} form={form} />}
    >
      <div className="-mx-4 border-b px-4 pb-4 sm:flex sm:items-start sm:gap-4">
        <Label htmlFor="member-message-channel" className="mb-2 shrink-0 sm:mb-0 sm:h-9">
          Post it in
        </Label>
        <ChannelPicker
          id="member-message-channel"
          value={draft.channelId}
          disabled={form.pending}
          inline
          create={{ guildId, name: kind.channelName, forEverybody: true, feature: kind.feature }}
          onChange={(channelId) => change({ channelId })}
        />
      </div>
      <DesignBuilder
        uploads={uploads}
        value={draft.message}
        onChange={(message) => change({ message })}
        templates={kind.templates}
        onReset={() => change({ message: kind.start })}
        presets={kind.presets}
        variables={variables}
        pictures={pictures}
        buttonChoices={LINKS_ONLY}
        cause={kind.cause(about.userName, serverName)}
        maxElements={WELCOME_MAX_ELEMENTS}
        disabled={form.pending}
        notes={<kind.Notes message={draft.message} serverName={serverName} onChange={(message) => change({ message })} />}
      />
      <MoreTexts
        message={draft.message}
        texts={draft.texts}
        onChange={(texts) => change({ texts })}
        variables={variables}
        pictures={pictures}
        problemsOf={(message) => kind.validate(message, serverName)}
        pings={kind.pings}
        disabled={form.pending}
      />
    </SettingsFormFrame>
  );
}
