"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Button, Card, CardContent, CardDescription, CardHeader, CardTitle, Switch } from "@repo/ui";
import { createLiveRole, saveLiveSettings } from "@/actions/discord/live";
import type { LiveSettingsInput } from "@/schemas/discord";
import type { PickerOption } from "@repo/ui/components/discord/options";
import { Picker } from "@repo/ui/components/discord/pickers";
import { SaveBar } from "@repo/ui/components/discord/save-bar";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { toastResult } from "@/components/discord/toast-result";
import { useActionTransition } from "@/hooks/use-action-transition";

interface LiveFormProps {
  initial: LiveSettingsInput;
  channels: PickerOption[];
  roles: PickerOption[];
  /** Roles without "display separately": picking one of these gets a hint, since the point is the member list. */
  unhoistedRoleIds: string[];
  /** The rest of the page (the two lists). The save bar comes after it, so it stays in view down there too. */
  children?: React.ReactNode;
}

export function LiveForm({ initial, channels, roles, unhoistedRoleIds, children }: LiveFormProps) {
  const router = useRouter();
  const [values, setValues] = useState(initial);
  const [saving, startSave] = useActionTransition();
  const [creating, startCreate] = useActionTransition();

  const dirty = JSON.stringify(values) !== JSON.stringify(initial);
  const busy = saving || creating;
  const set = <K extends keyof LiveSettingsInput>(key: K, value: LiveSettingsInput[K]) =>
    setValues((prev) => ({ ...prev, [key]: value }));

  const save = () =>
    startSave(async () => {
      if (toastResult(await saveLiveSettings(values), "Go-live settings saved.")) router.refresh();
    });

  const create = () =>
    startCreate(async () => {
      if (toastResult(await createLiveRole(), "Live role created and picked.")) router.refresh();
    });

  const roleNotHoisted = Boolean(values.liveRoleId && unhoistedRoleIds.includes(values.liveRoleId));

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle className="text-base">Go-live posts</CardTitle>
          <CardDescription>
            One post per stream for every linked user who hasn&apos;t switched it off. It follows title and category changes and updates itself when the stream ends.
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          <SettingRow htmlFor="live-enabled" label="Post go-live messages">
            <Switch id="live-enabled" checked={values.liveEnabled} onCheckedChange={(v) => set("liveEnabled", v)} disabled={busy} />
          </SettingRow>
          <SettingRow htmlFor="live-channel" label="Live channel" hint="Where go-live posts land. Text or announcement channels.">
            <Picker
              id="live-channel"
              options={channels}
              value={values.liveChannelId}
              onChange={(v) => set("liveChannelId", v)}
              placeholder="Pick a channel"
              emptyText="No channels match"
              disabled={busy}
            />
          </SettingRow>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">Live role</CardTitle>
          <CardDescription>
            Linked users get this role while they stream and lose it when they go offline. With &ldquo;Display role members separately&rdquo; on, they sit at the top of the member list. Works on its own, with or without posts.
          </CardDescription>
        </CardHeader>
        <CardContent className="divide-y">
          <SettingRow
            htmlFor="live-role"
            label="Role"
            hint={
              roleNotHoisted ? (
                <span className="text-amber-600 dark:text-amber-400">
                  This role isn&apos;t set to display separately, so live streamers won&apos;t show at the top. Turn it on in Server Settings, Roles.
                </span>
              ) : (
                "Leave empty to switch the live role off. The bot needs Manage Roles and a role above this one."
              )
            }
          >
            <Picker
              id="live-role"
              options={roles}
              value={values.liveRoleId}
              onChange={(v) => set("liveRoleId", v)}
              placeholder="No live role"
              emptyText="No roles match"
              disabled={busy}
            />
          </SettingRow>
          {!values.liveRoleId && (
            // The hint says why the button is off: a tooltip is no use on a phone.
            <SettingRow
              label="No role yet?"
              hint={dirty ? "Save your changes first, then create the role." : "Makes a purple “Live” role that displays separately, and picks it."}
            >
              <Button size="sm" variant="outline" className="h-11 md:h-8" onClick={create} disabled={busy || dirty}>
                {creating ? "Creating…" : "Create a Live role"}
              </Button>
            </SettingRow>
          )}
        </CardContent>
      </Card>

      {children}

      {/* One save for both cards: they write the same settings row. */}
      <SaveBar sticky dirty={dirty} pending={saving} onSave={save} onReset={() => setValues(initial)} />
    </div>
  );
}
