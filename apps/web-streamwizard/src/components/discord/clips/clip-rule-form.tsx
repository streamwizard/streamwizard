"use client";

import Link from "next/link";
import { ChevronDown } from "lucide-react";
import { Button, Collapsible, CollapsibleContent, CollapsibleTrigger, Input, Label, RadioGroup, RadioGroupItem } from "@repo/ui";
import { CLIP_VARIABLES } from "@repo/discord-message";
import type { PickerOption } from "@repo/ui/components/discord/options";
import { Picker } from "@repo/ui/components/discord/pickers";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { saveDiscordClipRule } from "@/actions/discord/clips";
import { ChannelPicker } from "@/components/discord/parts/channel-picker";
import { FollowersSwitch } from "@/components/discord/parts/followers-switch";
import { PickerNote } from "@/components/discord/parts/list-picker";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { VariableText } from "@/components/discord/parts/variable-text";
import type { PreviewChannel } from "@/lib/discord/clips/examples";
import { type ClipRuleDraft, type ClipRuleOnPage, NEW_CLIP_RULE, picksOtherClips, ruleInput } from "@/lib/discord/clips/rule-form";
import { clipRuleSchema, POST_TEXT_MAX } from "@/schemas/discord/clips";
import { ClipPreview } from "./clip-preview";
import { DeleteRule } from "./delete-rule";
import { LocalTime } from "./local-time";

export interface ClipRuleFormProps {
  guildId: string;
  /** Null for a new one. */
  rule: ClipRuleOnPage | null;
  folders: PickerOption[];
  channel: PreviewChannel;
  /** Whether the bot posts clips now. */
  enabled: boolean;
  /** There is no other rule: the switch goes on with the first one and off with the last. */
  isOnly: boolean;
  /** For a new one next to others: closes the form, after a save or with Cancel. */
  onClose?: () => void;
}

function savedText({ rule, enabled, isOnly }: Pick<ClipRuleFormProps, "rule" | "enabled" | "isOnly">): string {
  if (rule) return "Saved.";
  return enabled || isOnly ? "Saved. New clips go to that channel from now on." : "Saved. Nothing goes out until you switch clips on.";
}

/** One rule: which clips go to which channel, and what stands above them. */
export function ClipRuleForm({ guildId, rule, folders, channel, enabled, isOnly, onClose }: ClipRuleFormProps) {
  const saved = rule?.saved ?? NEW_CLIP_RULE;
  const input = (draft: ClipRuleDraft) => ruleInput(guildId, rule?.id ?? null, draft);
  const form = useSettingsForm({
    saved,
    save: (draft) => saveDiscordClipRule(input(draft)),
    check: (draft) => clipRuleSchema.safeParse(input(draft)).error?.issues[0]?.message ?? null,
    done: savedText({ rule, enabled, isOnly }),
    onSaved: onClose,
  });
  const { draft, change, pending } = form;
  const id = (field: string) => `clip-${rule?.id ?? "new"}-${field}`;
  const changedMore = draft.text !== "" || Number(draft.minViews) !== 0;

  return (
    <div>
      <SettingsFormFrame form={form} saveLabel={!rule && isOnly && !enabled ? "Save and switch on" : undefined}>
        <div className="space-y-5">
          {rule && <ProblemList problems={rule.problems} />}
          <SettingRow htmlFor={id("channel")} label="Channel" hint="Where the bot posts them.">
            <ChannelPicker id={id("channel")} value={draft.channelId} disabled={pending} create={{ guildId, name: "clips", feature: "clips" }} onChange={(channelId) => change({ channelId })} />
          </SettingRow>
          <FollowersSwitch
            id={id("followers")}
            channelId={draft.channelId}
            checked={draft.sendToFollowers}
            disabled={pending}
            hint="They get every clip of this rule."
            onChange={(sendToFollowers) => change({ sendToFollowers })}
          />

          <div className="space-y-2">
            <Label id={id("scope")}>Which clips</Label>
            <RadioGroup
              aria-labelledby={id("scope")}
              value={draft.scope}
              disabled={pending}
              onValueChange={(scope) => change({ scope: scope === "folder" ? "folder" : "all" })}
              className="gap-1"
            >
              <Scope id={id("all")} value="all" label="Every new clip of your channel" />
              <Scope id={id("folder")} value="folder" label="Only clips you put in a folder" />
            </RadioGroup>
            {draft.scope === "folder" && (
              <FolderPicker
                id={id("folder-pick")}
                folders={folders}
                value={draft.folderId}
                isGone={rule !== null && saved.scope === "folder" && saved.folderId === null}
                disabled={pending}
                onChange={(folderId) => change({ folderId })}
              />
            )}
            {draft.scope === "all" && (
              <PickerNote>
                We look for new clips every 5 minutes while you&apos;re live. A clip somebody makes later goes out after your next stream, if that&apos;s within a week.
              </PickerNote>
            )}
          </div>

          <Collapsible defaultOpen={changedMore}>
            <CollapsibleTrigger className="group text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex min-h-11 items-center gap-1 rounded text-sm outline-none focus-visible:ring-[3px] md:min-h-8">
              <ChevronDown aria-hidden className="h-4 w-4 transition-transform group-data-[state=closed]:-rotate-90 motion-reduce:transition-none" /> More options
            </CollapsibleTrigger>
            <CollapsibleContent className="mt-3 space-y-5">
              <div className="space-y-2">
                <Label htmlFor={id("views")}>Minimum views</Label>
                <Input
                  id={id("views")}
                  inputMode="numeric"
                  autoComplete="off"
                  className="w-32"
                  value={draft.minViews}
                  disabled={pending}
                  aria-describedby={id("views-hint")}
                  onChange={(event) => change({ minViews: event.target.value })}
                />
                <p id={id("views-hint")} className="text-muted-foreground text-sm" data-record="true">
                  With 0 every clip goes out. With more, a clip waits until enough people watched it on Twitch, for a week at most.
                </p>
              </div>
              <VariableText
                id={id("text")}
                label="Text above the clip"
                value={draft.text}
                onChange={(text) => change({ text })}
                variables={CLIP_VARIABLES}
                max={POST_TEXT_MAX}
                placeholder="New clip from {streamer}"
                hint="Stands above the clip's title and who made it. Leave it empty for just the clip. It never pings anyone, also not with @everyone in it."
                disabled={pending}
              />
              <ClipPreview text={draft.text} channel={channel} />
            </CollapsibleContent>
          </Collapsible>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-muted-foreground min-w-0 flex-1 basis-64 text-sm">
              {draft.scope === "folder" ? "Only clips you put in the folder after " : "Only clips made after "}
              {rule && !picksOtherClips(draft, saved) ? <LocalTime at={rule.postsFrom} /> : "you save this"} go to Discord.{" "}
              {draft.scope === "folder" ? "The ones that were in it before don't." : "Older ones never do."}
            </p>
            {rule && <DeleteRule guildId={guildId} ruleId={rule.id} isLast={isOnly} />}
            {onClose && (
              <Button type="button" variant="ghost" size="sm" className="h-11 md:h-8" disabled={pending} onClick={() => form.requestLeave(onClose)}>
                Cancel
              </Button>
            )}
          </div>
        </div>
      </SettingsFormFrame>
    </div>
  );
}

function Scope({ id, value, label }: { id: string; value: ClipRuleDraft["scope"]; label: string }) {
  return (
    <div className="flex items-center gap-3">
      <RadioGroupItem id={id} value={value} />
      <Label htmlFor={id} className="min-h-11 flex-1 cursor-pointer font-normal md:min-h-8">
        {label}
      </Label>
    </div>
  );
}

interface FolderPickerProps {
  id: string;
  folders: PickerOption[];
  value: string | null;
  /** The saved one was deleted. */
  isGone: boolean;
  disabled: boolean;
  onChange(value: string | null): void;
}

function FolderPicker({ id, folders, value, isGone, disabled, onChange }: FolderPickerProps) {
  if (folders.length === 0) {
    return (
      <p className="text-sm sm:pl-7">
        You don&apos;t have a clip folder {isGone ? "any more" : "yet"}.{" "}
        <Link href="/dashboard/clips" className="underline">
          Make one with your clips
        </Link>
        , then come back here.
      </p>
    );
  }
  return (
    <div className="space-y-1.5 sm:max-w-80 sm:pl-7">
      <Label htmlFor={id}>Folder</Label>
      <Picker
        id={id}
        options={folders}
        value={value}
        onChange={onChange}
        placeholder="Pick a folder"
        emptyText="No folder by that name."
        missingText="Deleted folder"
        disabled={disabled}
      />
      {isGone && value === null ? (
        <PickerNote wrong>The folder of this rule was deleted, so nothing goes out. Pick another one.</PickerNote>
      ) : (
        <PickerNote>A clip goes out once you put it in this folder. Folders inside it don&apos;t count.</PickerNote>
      )}
    </div>
  );
}
