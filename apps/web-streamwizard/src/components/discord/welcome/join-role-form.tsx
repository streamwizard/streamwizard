"use client";

import Link from "next/link";
import { Input, Label, RadioGroup, RadioGroupItem } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { saveDiscordJoinRole } from "@/actions/discord/welcome";
import { RolePicker } from "@/components/discord/parts/role-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { discordServerPath, RULES_PAGE } from "@/lib/discord/pages";
import { AGREE_TEXT, AGREE_TEXT_MAX } from "@/lib/discord/welcome/join-role";
import type { DiscordJoinRoleForm } from "@/schemas/discord/welcome";

interface JoinRoleFormProps {
  guildId: string;
  saved: DiscordJoinRoleForm;
  enabled: boolean;
  /** Discord shows the rules as they are saved, so the button can go under them. */
  rulesPosted: boolean;
}

/** The role for new members, and whether they get it by joining or by agreeing to the rules. */
export function JoinRoleForm({ guildId, saved, enabled, rulesPosted }: JoinRoleFormProps) {
  const switchesOn = saved.roleId === null && !enabled;
  const form = useSettingsForm<DiscordJoinRoleForm>({
    saved,
    save: (draft) => saveDiscordJoinRole({ guildId, ...draft }),
    done: enabled || switchesOn ? "Saved. It counts for everybody who joins from now on." : "Saved. Switch it on when you're ready.",
  });
  const { draft, change, pending } = form;
  const canWait = rulesPosted || saved.afterRules;

  return (
    <SettingsFormFrame form={form} saveLabel={switchesOn && draft.roleId ? "Save and switch on" : undefined}>
      <div>
        <SettingRow htmlFor="join-role" label="Role" hint="For new members. Bots don't get it.">
          <RolePicker id="join-role" value={draft.roleId} onChange={(roleId) => change({ roleId })} disabled={pending} />
        </SettingRow>
        <SettingRow label="When they get it" hint={canWait ? undefined : <PostRulesFirst guildId={guildId} />}>
          <RadioGroup
            aria-label="When they get it"
            className="w-full gap-0"
            value={draft.afterRules ? "rules" : "join"}
            onValueChange={(value) => change({ afterRules: value === "rules" })}
            disabled={pending}
          >
            <Label className="flex min-h-11 items-center gap-2 font-normal md:min-h-8" data-record="true">
              <RadioGroupItem value="join" />
              Right away
            </Label>
            <Label className="flex min-h-11 items-center gap-2 font-normal md:min-h-8" data-record="true">
              <RadioGroupItem value="rules" disabled={!canWait} />
              After they agree to the rules
            </Label>
          </RadioGroup>
        </SettingRow>
        {draft.afterRules && (
          <SettingRow htmlFor="agree-text" label="Text on the button" hint="The bot puts this button under your rules.">
            <Input
              id="agree-text"
              className="h-11 md:h-9"
              value={draft.buttonText}
              maxLength={AGREE_TEXT_MAX}
              placeholder={AGREE_TEXT}
              disabled={pending}
              onChange={(event) => change({ buttonText: event.target.value })}
            />
          </SettingRow>
        )}
      </div>
      <p className="text-muted-foreground text-sm" data-record="true">
        {draft.afterRules && "People who are already in your server keep what they have, and can press the button too. "}
        The role only opens channels if you set it up that way in Discord, in the permissions of those channels.
      </p>
    </SettingsFormFrame>
  );
}

function PostRulesFirst({ guildId }: { guildId: string }) {
  return (
    <>
      Want them to agree first?{" "}
      <Link href={discordServerPath(guildId, RULES_PAGE)} className="text-foreground underline">
        Post your rules
      </Link>
      .
    </>
  );
}
