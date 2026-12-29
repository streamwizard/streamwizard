"use client";

import {
  Button,
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
  Switch,
} from "@repo/ui";
import { usePathname, useRouter } from "next/navigation";
import { useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { toast } from "sonner";
import { createWorkflowReward } from "@/actions/workflows/rewards";
import { TWITCH_SCOPE_COPY, TwitchConnectButton } from "@/components/shared/twitch/twitch-scope-banner";
import { requestOrFail } from "@/lib/actions/guard-request";
import { useBuilderOptions } from "../builder-options";
import { OptionPicker } from "@/components/shared/fields/option-picker";
import { rewardNotice } from "./reward-notice";

type RewardPickerProps = {
  id: string;
  value: unknown;
  /** Only rewards StreamWizard made, the ones a workflow may change; offers to make one. */
  oursOnly: boolean;
  onChange(value: string | undefined): void;
};

/** A new reward's form: title, cost, an optional prompt and text box, and a color. */
function NewRewardDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange(open: boolean): void; onCreated(reward: { id: string; title: string }): void }) {
  const [title, setTitle] = useState("");
  const [cost, setCost] = useState(1000);
  const [prompt, setPrompt] = useState("");
  const [inputRequired, setInputRequired] = useState(false);
  const [color, setColor] = useState("#9e7aff");
  const [needsScope, setNeedsScope] = useState(false);
  const [pending, startTransition] = useActionTransition();
  const pathname = usePathname();

  const create = () =>
    startTransition(async () => {
      const { reward, error, needsScope: missing } = await requestOrFail(
        () => createWorkflowReward({ title, cost, prompt, inputRequired, color }),
        (error): Awaited<ReturnType<typeof createWorkflowReward>> => ({ reward: null, error }),
        "StreamWizard didn't answer. Check if the reward is on your channel before you try again.",
      );
      if (!reward) {
        if (missing) setNeedsScope(true);
        else toast.error(error ?? "Couldn't make the reward.");
        return;
      }
      toast.success(`Made "${reward.title}" on your channel.`);
      onCreated(reward);
      onOpenChange(false);
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle data-record="true">New channel point reward</DialogTitle>
          <DialogDescription data-record="true">
            It shows up on your channel right away. Because StreamWizard makes it, your workflows can turn it on and off, change it, and complete or
            refund it.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-3">
          <div className="space-y-1">
            <Label htmlFor="new-reward-title">Title</Label>
            <Input id="new-reward-title" maxLength={45} value={title} onChange={(e) => setTitle(e.target.value)} placeholder="Hydrate!" />
          </div>
          <div className="space-y-1">
            <Label htmlFor="new-reward-cost">Cost (points)</Label>
            <Input id="new-reward-cost" type="number" min={1} className="w-32" value={cost} onChange={(e) => setCost(Math.max(1, Math.trunc(Number(e.target.value) || 1)))} />
          </div>
          <div className="space-y-1">
            <Label htmlFor="new-reward-prompt">Description</Label>
            <Input id="new-reward-prompt" maxLength={200} value={prompt} onChange={(e) => setPrompt(e.target.value)} placeholder="Optional" />
          </div>
          <div className="flex items-center gap-2">
            <Switch id="new-reward-input" checked={inputRequired} onCheckedChange={setInputRequired} />
            <Label htmlFor="new-reward-input">Viewers type a message with it</Label>
          </div>
          <div className="flex items-center gap-2">
            <Label htmlFor="new-reward-color">Color</Label>
            <Input id="new-reward-color" type="color" className="h-8 w-12 cursor-pointer p-1" value={color} onChange={(e) => setColor(e.target.value)} />
          </div>
        </div>
        {needsScope && (
          <div className="bg-muted space-y-2 rounded-md p-3 text-sm">
            <p className="font-medium" data-record="true">
              {TWITCH_SCOPE_COPY.workflow_rewards.title}
            </p>
            <p className="text-muted-foreground" data-record="true">
              Save your workflow first: this goes to Twitch and back. Then make the reward again.
            </p>
            <TwitchConnectButton feature="workflow_rewards" next={pathname} />
          </div>
        )}
        <DialogFooter>
          <Button type="button" variant="ghost" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button type="button" disabled={pending || !title.trim()} onClick={create}>
            Make the reward
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/**
 * The reward a step uses. A trigger can listen to any reward ("Any reward"
 * included); a step that changes a reward lists only StreamWizard's own and
 * offers to make one.
 */
export function RewardPicker({ id, value, oursOnly, onChange }: RewardPickerProps) {
  const { rewards: loaded } = useBuilderOptions();
  const router = useRouter();
  const [making, setMaking] = useState(false);
  const [made, setMade] = useState<{ id: string; title: string } | null>(null);
  // A reward made here isn't on the page's list until that reloads.
  const rewards = loaded && made && !loaded.some((reward) => reward.id === made.id) ? [...loaded, { ...made, ours: true }] : loaded;
  const current = typeof value === "string" ? value : "";
  const notice = rewardNotice(rewards, current, oursOnly);
  if (rewards === null) {
    return (
      <p className="text-muted-foreground text-sm" data-record="true">
        {notice}
      </p>
    );
  }
  const listed = oursOnly ? rewards.filter((reward) => reward.ours) : rewards;
  const options = [
    ...(oursOnly ? [] : [{ value: "", label: "Any reward" }]),
    ...listed.map((reward) => ({ value: reward.id, label: reward.title, detail: reward.ours ? "StreamWizard" : undefined })),
  ];

  return (
    <div className="space-y-2">
      <OptionPicker
        id={id}
        value={current}
        placeholder={options.length === 0 ? "No StreamWizard rewards yet: make one" : notice ? "Pick another reward" : "Pick a reward"}
        options={options}
        onChange={(next) => onChange(next || undefined)}
        action={{ label: "New reward", onSelect: () => setMaking(true) }}
      />
      {notice && <p className="text-xs text-red-600">{notice}</p>}
      <NewRewardDialog
        open={making}
        onOpenChange={setMaking}
        onCreated={(reward) => {
          setMade(reward);
          onChange(reward.id);
          // The picker's list comes from the page; reload it so the new reward shows.
          router.refresh();
        }}
      />
    </div>
  );
}
