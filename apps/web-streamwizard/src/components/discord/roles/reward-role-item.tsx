"use client";

import { type ReactNode, Suspense, use, useId, useState } from "react";
import { toast } from "sonner";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Button,
  Checkbox,
  Input,
  Label,
} from "@repo/ui";
import { Picker } from "@repo/ui/components/discord/pickers";
import { SettingRow } from "@repo/ui/components/discord/setting-row";
import { addDiscordRewardRole, changeDiscordRewardRole, removeDiscordRewardRole } from "@/actions/discord/roles";
import { PickerNote } from "@/components/discord/parts/list-picker";
import { ProblemList } from "@/components/discord/parts/problem-list";
import { RolePicker } from "@/components/discord/parts/role-picker";
import { SettingsFormFrame } from "@/components/discord/parts/settings-form-frame";
import { type SettingsForm, useSettingsForm } from "@/components/discord/parts/use-settings-form";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { RewardRole } from "@/lib/discord/roles/load";
import { checkRewardDraft, DEFAULT_DAYS, daysOf, type RewardDraft, toDraft } from "@/lib/discord/roles/reward-draft";
import type { ChannelReward, ChannelRewards } from "@/lib/discord/roles/rewards";

const NEW_ROLE = "Once you save, everybody who redeemed it so far loses the old role. The new one is for redemptions from then on.";
const NEW_DAYS = "Counts for redemptions from now on. Who has the role keeps the days they got.";
const GONE_ON_TWITCH =
  "This reward isn't on your Twitch channel any more, so nobody can redeem it. Who got the role keeps it until their days are over.";

/** The role and the days, the same for a new one and one that is there. */
function RoleAndDays({ form, note, daysNote }: { form: SettingsForm<RewardDraft>; note?: string | null; daysNote?: string | null }) {
  const id = useId();
  const { draft, change, pending } = form;
  return (
    <>
      <SettingRow htmlFor={`${id}-role`} label="Role" hint="What they get in Discord.">
        <div className="w-full min-w-0 space-y-1.5">
          <RolePicker id={`${id}-role`} value={draft.roleId} onChange={(roleId) => change({ roleId })} disabled={pending} />
          {note && <PickerNote>{note}</PickerNote>}
        </div>
      </SettingRow>
      <SettingRow htmlFor={`${id}-days`} label="How long" hint="Counted from when they get the role.">
        <div className="w-full min-w-0 space-y-2">
          <div className="flex min-h-11 flex-wrap items-center gap-x-4 gap-y-2 md:min-h-9">
            <div className="flex items-center gap-2 text-sm">
              <Input
                id={`${id}-days`}
                type="number"
                inputMode="numeric"
                min={1}
                max={365}
                className="h-11 w-20 md:h-9"
                value={draft.stays ? "" : draft.days}
                placeholder={draft.stays ? "∞" : undefined}
                onChange={(event) => change({ days: event.target.value })}
                disabled={pending || draft.stays}
              />
              days
            </div>
            <div className="flex items-center gap-2">
              <Checkbox id={`${id}-stays`} checked={draft.stays} onCheckedChange={(stays) => change({ stays: stays === true })} disabled={pending} />
              <Label htmlFor={`${id}-stays`} className="font-normal">
                They keep it
              </Label>
            </div>
          </div>
          {daysNote && <PickerNote>{daysNote}</PickerNote>}
        </div>
      </SettingRow>
    </>
  );
}

function RewardBlock({ title, action, children }: { title: string; action: ReactNode; children: ReactNode }) {
  return (
    <div className="space-y-4 py-4">
      <div className="flex items-start justify-between gap-3">
        <h4 className="min-w-0 pt-1.5 text-sm font-medium break-words">{title}</h4>
        {action}
      </div>
      {children}
    </div>
  );
}

/** One reward that gives a role: change the role or the days, or stop. */
export function RewardRoleItem({ guildId, rule, rewards }: { guildId: string; rule: RewardRole; rewards: Promise<ChannelRewards> }) {
  const saved = toDraft(rule);
  const form = useSettingsForm<RewardDraft>({
    saved,
    save: (draft) => changeDiscordRewardRole({ guildId, ruleId: rule.ruleId, roleId: draft.roleId ?? "", days: daysOf(draft) }),
    check: checkRewardDraft,
    done: "Saved.",
  });
  const { roleId } = form.draft;
  const newRole = roleId !== null && roleId !== rule.roleId;
  const newDays = daysOf(form.draft) !== rule.days;

  return (
    <RewardBlock title={rule.rewardTitle} action={<RemoveRewardRole guildId={guildId} rule={rule} disabled={form.pending} />}>
      <Suspense>
        <RewardGone rewards={rewards} rewardId={rule.rewardId} />
      </Suspense>
      <ProblemList problems={roleId === rule.roleId ? rule.problems : []} />
      <SettingsFormFrame form={form}>
        <div className="divide-y">
          <RoleAndDays
            form={form}
            note={newRole ? NEW_ROLE : null}
            daysNote={newDays ? NEW_DAYS : null}
          />
        </div>
      </SettingsFormFrame>
    </RewardBlock>
  );
}

/** Only when Twitch gave the list: no answer doesn't mean that the reward is gone. */
function RewardGone({ rewards, rewardId }: { rewards: Promise<ChannelRewards>; rewardId: string }) {
  const answer = use(rewards);
  if (answer.status !== "ready" || answer.rewards.some(({ id }) => id === rewardId)) return null;
  return <ProblemList problems={[GONE_ON_TWITCH]} />;
}

function RemoveRewardRole({ guildId, rule, disabled }: { guildId: string; rule: RewardRole; disabled: boolean }) {
  const [confirming, setConfirming] = useState(false);
  const [pending, startTransition] = useActionTransition();

  function remove() {
    startTransition(async () => {
      const answer = await removeDiscordRewardRole({ guildId, ruleId: rule.ruleId });
      if (answer.success) toast.success(`"${rule.rewardTitle}" gives no role any more.`);
      else toast.error(answer.error, { duration: 10_000 });
    }, "StreamWizard didn't answer. Reload the page to see if it's gone before you try again.");
  }

  return (
    <>
      <Button
        variant="ghost"
        size="sm"
        className="h-11 shrink-0 md:h-8"
        aria-label={`Remove the role for ${rule.rewardTitle}`}
        disabled={disabled || pending}
        onClick={() => setConfirming(true)}
      >
        {pending ? "Removing…" : "Remove"}
      </Button>
      <AlertDialog open={confirming} onOpenChange={setConfirming}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle className="break-words">Stop giving a role for &quot;{rule.rewardTitle}&quot;?</AlertDialogTitle>
            <AlertDialogDescription>
              Everybody who got the role this way loses it, also when their days aren&apos;t over. Their points don&apos;t come back.
              The reward itself stays on your channel.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep it</AlertDialogCancel>
            <AlertDialogAction variant="destructive" onClick={remove}>
              Remove
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

interface NewRewardRoleProps {
  guildId: string;
  rewards: ChannelReward[];
  taken: string[];
  onClose(): void;
}

/** The form for one more reward. */
export function NewRewardRole({ guildId, rewards, taken, onClose }: NewRewardRoleProps) {
  const id = useId();
  const form = useSettingsForm<RewardDraft & { rewardId: string | null }>({
    saved: { rewardId: null, ...toDraft({ roleId: null, days: DEFAULT_DAYS }) },
    save: (draft) => addDiscordRewardRole({ guildId, rewardId: draft.rewardId ?? "", roleId: draft.roleId ?? "", days: daysOf(draft) }),
    check: (draft) => (draft.rewardId ? checkRewardDraft(draft) : "Pick a reward first."),
    done: "Saved. Whoever redeems it from now on gets the role.",
    onSaved: onClose,
  });
  const options = rewards.map((reward) => ({
    value: reward.id,
    label: reward.title,
    disabledReason: taken.includes(reward.id) ? "Gives a role here already." : undefined,
  }));

  return (
    <RewardBlock
      title="New channel point role"
      action={
        <Button variant="ghost" size="sm" className="h-11 shrink-0 md:h-8" disabled={form.pending} onClick={() => form.requestLeave(onClose)}>
          Cancel
        </Button>
      }
    >
      <SettingsFormFrame form={form} saveLabel="Add role">
        <div className="divide-y">
          <SettingRow htmlFor={id} label="Reward" hint="What they redeem on Twitch.">
            <Picker
              id={id}
              value={form.draft.rewardId}
              options={options}
              onChange={(rewardId) => form.change({ rewardId })}
              placeholder="Pick a reward"
              emptyText="No reward by that name."
              disabled={form.pending}
            />
          </SettingRow>
          <RoleAndDays form={form} />
        </div>
      </SettingsFormFrame>
    </RewardBlock>
  );
}
