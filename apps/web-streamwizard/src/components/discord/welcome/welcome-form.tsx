"use client";

import type { ReactNode } from "react";
import { parseBuiltMessage } from "@repo/discord-message";
import { Card } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { MessageBuilder } from "@repo/ui/message-builder";
import { saveDiscordWelcome } from "@/actions/discord/welcome";
import { DISCORD_BOT } from "@/components/discord/parts/components-preview";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { RolePicker } from "@/components/discord/parts/role-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { WELCOME_MAX_ELEMENTS, WELCOME_PRESETS, welcomeVariables } from "@/lib/discord/welcome/message";
import type { DiscordWelcomeForm } from "@/schemas/discord/welcome";
import { MessageNotes } from "./message-notes";
import { SendTest } from "./send-test";

/** The builder offers no buttons that do something, no banners and no themes here. */
const LINKS_ONLY = { actions: [] };
const NO_THEMES: [] = [];

interface WelcomeFormProps {
  guildId: string;
  serverName: string;
  saved: DiscordWelcomeForm;
  /** The message, the role or both are switched on. */
  isOn: boolean;
  /** A message and a channel are saved, so the bot has something to post. */
  canTest: boolean;
  /** The switches, with what stands in their way. */
  welcomeHead: ReactNode;
  roleHead: ReactNode;
}

/** Everything that happens when somebody joins: the welcome message and the role, saved together. */
export function WelcomeForm({ guildId, serverName, saved, isOn, canTest, welcomeHead, roleHead }: WelcomeFormProps) {
  const form = useSettingsForm<DiscordWelcomeForm>({
    saved,
    save: (draft) => saveDiscordWelcome({ guildId, ...draft }),
    done: isOn ? "Saved. It counts for everybody who joins from now on." : "Saved. Nothing happens yet: switch on the message or the role when you're ready.",
  });
  const { draft, change } = form;
  const variables = welcomeVariables(serverName);

  return (
    <SettingsFormFrame form={form} sticky>
      <div className="space-y-8">
        <section className="space-y-4" aria-label="Welcome message">
          {welcomeHead}
          <Card className="gap-0 p-4">
            <SettingRow htmlFor="welcome-channel" label="Channel" hint="Where the bot welcomes people.">
              <ChannelPicker id="welcome-channel" value={draft.channelId} onChange={(channelId) => change({ channelId })} />
            </SettingRow>
          </Card>
          <div className="space-y-3">
            <h2 className="font-medium" data-record="true">
              Message
            </h2>
            <MessageBuilder
              value={draft.message}
              // In the order it is stored in, or a saved message still looks changed.
              onChange={(message) => change({ message: parseBuiltMessage(message) ?? message })}
              presets={WELCOME_PRESETS}
              variables={variables}
              buttonChoices={LINKS_ONLY}
              themes={NO_THEMES}
              themePanel={false}
              bot={DISCORD_BOT}
              maxElements={WELCOME_MAX_ELEMENTS}
              disabled={form.pending}
            />
            <MessageNotes message={draft.message} serverName={serverName} onChange={(message) => change({ message })} />
          </div>
          <SendTest guildId={guildId} canTest={canTest} unsaved={form.dirty} />
        </section>

        <section className="space-y-4" aria-label="Role for new members">
          {roleHead}
          <Card className="gap-0 p-4">
            <SettingRow htmlFor="join-role" label="Role" hint="Everybody who joins gets it. Bots don't.">
              <RolePicker id="join-role" value={draft.roleId} onChange={(roleId) => change({ roleId })} />
            </SettingRow>
          </Card>
          <p className="text-muted-foreground text-sm" data-record="true">
            If new members have to accept your server&apos;s rules first, they get the message and the role once they did.
          </p>
        </section>
      </div>
    </SettingsFormFrame>
  );
}
