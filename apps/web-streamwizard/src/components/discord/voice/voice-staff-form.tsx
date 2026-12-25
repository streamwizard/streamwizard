"use client";

import { Card, Label } from "@repo/ui";
import { saveDiscordVoiceStaff } from "@/actions/discord/voice";
import { GivenRoleWarnings } from "@/components/discord/parts/given-roles";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { StaffRolesPicker } from "@/components/discord/rooms/staff-role-pickers";

/** The roles that can step in when a member's channel gets out of hand. */
export function VoiceStaffForm({ guildId, staffRoleIds }: { guildId: string; staffRoleIds: string[] }) {
  const form = useSettingsForm({
    saved: { staffRoleIds },
    save: (draft) => saveDiscordVoiceStaff({ guildId, ...draft }),
    done: "Saved. It counts for the channels that are open now too.",
  });

  return (
    <Card className="gap-0 p-4">
      <SettingsFormFrame form={form}>
        <div className="space-y-2">
          <Label htmlFor="voice-staff">Roles that can manage every channel</Label>
          <StaffRolesPicker id="voice-staff" value={form.draft.staffRoleIds} disabled={form.pending} onChange={(next) => form.change({ staffRoleIds: next })} />
          <p className="text-muted-foreground text-xs">Your mods, for example. They can always get in, also when somebody locked or hid their channel.</p>
          <GivenRoleWarnings of="voice" picked={form.draft.staffRoleIds} />
        </div>
      </SettingsFormFrame>
    </Card>
  );
}
