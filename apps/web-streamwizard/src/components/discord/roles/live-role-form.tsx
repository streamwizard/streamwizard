"use client";

import { useId } from "react";
import Link from "next/link";
import { Card } from "@repo/ui";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { saveDiscordLiveRole } from "@/actions/discord/roles";
import { PickerNote } from "@/components/discord/parts/list-picker";
import { RolePicker } from "@/components/discord/parts/role-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import type { RolesPage } from "@/lib/discord/roles/load";

interface LiveRoleFormProps {
  guildId: string;
  roleId: string | null;
  enabled: boolean;
  streamer: RolesPage["streamer"];
}

/** The role the streamer has while they stream, and who that is. */
export function LiveRoleForm({ guildId, roleId, enabled, streamer }: LiveRoleFormProps) {
  const id = useId();
  const form = useSettingsForm<{ roleId: string | null }>({
    saved: { roleId },
    save: (draft) => saveDiscordLiveRole({ guildId, roleId: draft.roleId }),
    done: enabled ? "Saved." : "Saved. Switch the live role on to use it.",
  });
  const picked = form.draft.roleId;

  return (
    <Card className="gap-4 p-4">
      <SettingsFormFrame form={form}>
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
    </Card>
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
