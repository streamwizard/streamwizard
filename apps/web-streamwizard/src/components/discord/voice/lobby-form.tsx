"use client";

import { Trash2 } from "lucide-react";
import { Button, Checkbox, Input, Label } from "@repo/ui";
import { DEFAULT_VOICE_NAME_TEMPLATE, VOICE_NAME_TEMPLATE_MAX, VOICE_USER_LIMIT_MAX } from "@repo/supabase/queries/discord/voice";
import { deleteDiscordVoiceLobby, saveDiscordVoiceLobby } from "@/actions/discord/voice";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { ConfirmButton } from "@/components/discord/rooms/confirm-button";
import { MoreOptions } from "@/components/discord/rooms/more-options";
import { exampleChannelName } from "@/lib/discord/voice/name-example";
import { voiceLobbySchema } from "@/schemas/discord/voice";
import type { LobbyRow } from "@/server/discord/voice/page-data";

interface LobbyFormProps {
  guildId: string;
  /** Null for a new one. */
  lobby: LobbyRow | null;
  /** Voice is off, and saving the first lobby switches it on. */
  switchesOn?: boolean;
  /** Closes the form of a new lobby. */
  onDone?: () => void;
  /** There is no lobby yet, so this form can't be closed. */
  isFirst?: boolean;
}

interface Draft {
  channelId: string | null;
  categoryId: string | null;
  nameTemplate: string;
  userLimit: string;
  remember: boolean;
}

const NEW_LOBBY: Draft = { channelId: null, categoryId: null, nameTemplate: DEFAULT_VOICE_NAME_TEMPLATE, userLimit: "", remember: true };

/** One lobby: which voice channel people join, and what they get. */
export function LobbyForm({ guildId, lobby, switchesOn = false, onDone, isFirst = false }: LobbyFormProps) {
  const input = ({ channelId, userLimit, ...draft }: Draft) => ({
    guildId,
    ...(lobby && { lobbyId: lobby.id }),
    ...draft,
    channelId: channelId ?? "",
    userLimit: userLimit.trim() === "" ? null : Number(userLimit),
  });
  const form = useSettingsForm<Draft>({
    saved: lobby ? { ...lobby.saved, userLimit: lobby.saved.userLimit?.toString() ?? "" } : NEW_LOBBY,
    save: (draft) => saveDiscordVoiceLobby(input(draft)),
    check: (draft) => voiceLobbySchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: switchesOn ? "Saved, and voice channels are on. Join the lobby to try it." : "Saved.",
    onSaved: onDone,
  });
  const { draft, change, pending } = form;
  const id = (field: string) => `lobby-${lobby?.id ?? "new"}-${field}`;

  return (
    <SettingsFormFrame form={form} saveLabel={switchesOn ? "Save and switch on" : undefined}>
      <div className="space-y-5">
        <div className="space-y-2">
          <Label htmlFor={id("channel")}>Voice channel people join</Label>
          <ChannelPicker id={id("channel")} kinds={["voice"]} value={draft.channelId} placeholder="Pick a voice channel" disabled={pending} onChange={(channelId) => change({ channelId })} />
          <p className="text-muted-foreground text-xs">{'Make one in Discord first, named something like "Join to create". Whoever joins it is moved to a channel of their own right away.'}</p>
        </div>
        <MoreOptions>
          <div className="space-y-2">
            <Label htmlFor={id("category")}>Where new channels go</Label>
            <ChannelPicker id={id("category")} kinds={["category"]} value={draft.categoryId} placeholder="Next to the lobby" disabled={pending} onChange={(categoryId) => change({ categoryId })} />
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("name")}>Name of a new channel</Label>
            <Input
              id={id("name")}
              value={draft.nameTemplate}
              maxLength={VOICE_NAME_TEMPLATE_MAX}
              disabled={pending}
              aria-describedby={id("name-hint")}
              onChange={(event) => change({ nameTemplate: event.target.value })}
            />
            <p id={id("name-hint")} className="text-muted-foreground text-xs break-words" data-record="true">
              {"{username} is their Discord name, {displayname} the name they have in your server."} For Wumpus it becomes: {exampleChannelName(draft.nameTemplate)}
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor={id("limit")}>How many people fit in</Label>
            <Input
              id={id("limit")}
              type="number"
              inputMode="numeric"
              min={1}
              max={VOICE_USER_LIMIT_MAX}
              className="w-24"
              value={draft.userLimit}
              disabled={pending}
              aria-describedby={id("limit-hint")}
              onChange={(event) => change({ userLimit: event.target.value })}
            />
            <p id={id("limit-hint")} className="text-muted-foreground text-xs">
              Leave it empty for no limit. Members can change it for their own channel.
            </p>
          </div>
          <Label className="flex min-h-11 items-center gap-3 font-normal md:min-h-8">
            <Checkbox checked={draft.remember} disabled={pending} onCheckedChange={(on) => change({ remember: on === true })} />
            Remember what members changed, for their next channel
          </Label>
        </MoreOptions>
        <div className="flex flex-wrap justify-end gap-2 empty:hidden">
          {onDone && !isFirst && (
            <Button type="button" size="sm" variant="ghost" className="h-11 md:h-8" disabled={pending} onClick={() => form.requestLeave(onDone)}>
              Cancel
            </Button>
          )}
          {lobby && (
            <ConfirmButton
              label="Delete lobby"
              icon={<Trash2 aria-hidden />}
              title="Delete this lobby?"
              description="Joining it doesn't make a channel any more. The voice channel itself stays in Discord, and channels that are open now stay until everybody left."
              action={() => deleteDiscordVoiceLobby({ guildId, lobbyId: lobby.id })}
              done="Lobby deleted."
              lostAnswer="StreamWizard didn't answer. Reload the page to see if it's gone before you try again."
              disabled={pending}
            />
          )}
        </div>
      </div>
    </SettingsFormFrame>
  );
}
