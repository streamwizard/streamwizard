"use client";

import { Label } from "@repo/ui/components/ui/label";
import { saveDiscordWelcome } from "@/actions/discord/welcome";
import { DesignBuilder } from "@/components/discord/messages/design-builder";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { DEFAULT_WELCOME, type ExampleMember, WELCOME_MAX_ELEMENTS, WELCOME_PRESETS, WUMPUS, welcomePictures, welcomeVariables } from "@/lib/discord/welcome/message";
import { WELCOME_TEMPLATES } from "@/lib/discord/welcome/templates";
import type { DiscordWelcomeForm } from "@/schemas/discord/welcome";
import { MessageNotes } from "./message-notes";
import { SendTest } from "./send-test";

/** No buttons that do something: the bot has none on a welcome. */
const LINKS_ONLY = { actions: [] };

interface WelcomeFormProps {
  guildId: string;
  serverName: string;
  /** The address of the server's icon. */
  serverIcon: string | null;
  /** Who joins in the preview: the streamer. Null when Discord didn't say who that is. */
  member: ExampleMember | null;
  saved: DiscordWelcomeForm;
  /** The message is switched on. */
  isOn: boolean;
  /** No channel was ever picked, so saving one also switches it on. */
  switchesOn: boolean;
  /** A message and a channel are saved, so the bot has something to post. */
  canTest: boolean;
  /** Whether they can put their own pictures on a banner. */
  uploads: boolean;
}

/** What the bot posts when somebody joins, and where. */
export function WelcomeForm({ guildId, serverName, serverIcon, member, saved, isOn, switchesOn, canTest, uploads }: WelcomeFormProps) {
  const form = useSettingsForm<DiscordWelcomeForm>({
    saved,
    save: (draft) => saveDiscordWelcome({ guildId, ...draft }),
    done: ({ channelId }) => {
      if (!channelId) return "Saved. Nothing happens yet: pick a channel when you're ready.";
      return isOn || switchesOn ? "Saved. It counts for everybody who joins from now on." : "Saved. Nothing happens yet: switch the message on when you're ready.";
    },
  });
  const { draft, change } = form;
  const joins = member ?? WUMPUS;
  const variables = welcomeVariables(serverName, joins);

  return (
    <SettingsFormFrame
      form={form}
      saveLabel={switchesOn && draft.channelId ? "Save and switch on" : undefined}
      actions={<SendTest guildId={guildId} channelId={draft.channelId} canTest={canTest} switchesOn={switchesOn} form={form} />}
    >
      <div className="-mx-4 border-b px-4 pb-4 sm:flex sm:items-start sm:gap-4">
        <Label htmlFor="welcome-channel" className="mb-2 shrink-0 sm:mb-0 sm:h-9">
          Post it in
        </Label>
        <ChannelPicker
          id="welcome-channel"
          value={draft.channelId}
          disabled={form.pending}
          inline
          create={{ guildId, name: "welcome", forEverybody: true, feature: "welcome" }}
          onChange={(channelId) => change({ channelId })}
        />
      </div>
      <DesignBuilder
        uploads={uploads}
        value={draft.message}
        onChange={(message) => change({ message })}
        templates={WELCOME_TEMPLATES}
        onReset={() => change({ message: DEFAULT_WELCOME })}
        presets={WELCOME_PRESETS}
        variables={variables}
        pictures={welcomePictures(serverIcon, joins)}
        buttonChoices={LINKS_ONLY}
        cause={`${joins.userName} joins ${serverName}`}
        maxElements={WELCOME_MAX_ELEMENTS}
        disabled={form.pending}
        notes={<MessageNotes message={draft.message} serverName={serverName} onChange={(message) => change({ message })} />}
      />
    </SettingsFormFrame>
  );
}
