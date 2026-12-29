"use client";

import { useId } from "react";
import Link from "next/link";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { saveDiscordLiveRole } from "@/actions/discord/roles";
import { PickerNote } from "@/components/discord/parts/list-picker";
import { RolePicker } from "@/components/discord/parts/role-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import type { LiveRolePage } from "@/lib/discord/roles/load";

interface LiveRoleFormProps {
  guildId: string;
  roleId: string | null;
  enabled: boolean;
  streamer: LiveRolePage["streamer"];
}

/** The role the streamer has while they stream, and who that is. */
export function LiveRoleForm({ guildId, roleId, enabled, streamer }: LiveRoleFormProps) {
  const id = useId();
  // Nothing was picked before, so there is nothing else to wait for.
  const switchesOn = roleId === null && !enabled;
  const form = useSettingsForm<{ roleId: string | null }>({
    saved: { roleId },
    save: (draft) => saveDiscordLiveRole({ guildId, roleId: draft.roleId }),
    done: switchesOn ? "Saved. You get it the next time you go live." : "Saved.",
  });
  const picked = form.draft.roleId;

  return (
    <SettingsFormFrame form={form} saveLabel={switchesOn ? "Save and switch on" : undefined}>
      <SettingRow htmlFor={id} label="Role" hint={<WhoGetsIt streamer={streamer} />}>
        <div className="w-full min-w-0 space-y-1.5">
          <RolePicker id={id} value={picked} onChange={(next) => form.change({ roleId: next })} disabled={form.pending} />
          {roleId && picked === null && (
            <PickerNote>Once you save, the live role goes off, and comes off if you&apos;re live now.</PickerNote>
          )}
          {roleId && picked && picked !== roleId && enabled && (
            <PickerNote>If you&apos;re live now, the old role comes off and you get the new one within a minute or two.</PickerNote>
          )}
        </div>
      </SettingRow>
    </SettingsFormFrame>
  );
}

function WhoGetsIt({ streamer }: Pick<LiveRoleFormProps, "streamer">) {
  if (streamer) {
    return streamer.name ? (
      <>
        For <span className="text-foreground">{streamer.name}</span>, the Discord account you connected to StreamWizard.
      </>
    ) : (
      "For the Discord account you connected to StreamWizard."
    );
  }
  return (
    <>
      For the Discord account that added the bot. Is that somebody else?{" "}
      <Link href="/dashboard/settings/integrations" className="text-foreground underline">
        Connect your own Discord
      </Link>
      .
    </>
  );
}
