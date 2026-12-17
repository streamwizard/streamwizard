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
import { Plus } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState, useTransition } from "react";
import { toast } from "sonner";
import { createWorkflowReward } from "@/actions/workflows/rewards";
import { useBuilderOptions } from "../builder-options";
import { OptionPicker } from "./option-picker";

type RewardPickerProps = {
  id: string;
  value: unknown;
  /** Only rewards StreamWizard made, the ones a workflow may change; offers to make one. */
  oursOnly: boolean;
  onChange(value: string | undefined): void;
};

/** A new reward's form: title, cost, an optional prompt and text box, and a color. */
function NewRewardDialog({ open, onOpenChange, onCreated }: { open: boolean; onOpenChange(open: boolean): void; onCreated(id: string): void }) {
  const [title, setTitle] = useState("");
  const [cost, setCost] = useState(1000);
  const [prompt, setPrompt] = useState("");
  const [inputRequired, setInputRequired] = useState(false);
  const [color, setColor] = useState("#9e7aff");
  const [pending, startTransition] = useTransition();

  const create = () =>
    startTransition(async () => {
      const { reward, error } = await createWorkflowReward({ title, cost, prompt, inputRequired, color });
      if (!reward) {
        toast.error(error ?? "Couldn't make the reward.");
        return;
      }
      toast.success(`Made "${reward.title}" on your channel.`);
      onCreated(reward.id);
      onOpenChange(false);
    });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle data-record="true">New StreamWizard reward</DialogTitle>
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
  const { rewards } = useBuilderOptions();
  const router = useRouter();
  const [making, setMaking] = useState(false);
  if (rewards === null) {
    return (
      <p className="text-muted-foreground text-sm" data-record="true">
        {oursOnly ? "Couldn't load your rewards from Twitch." : "Couldn't load your rewards from Twitch. It runs on any reward for now."}
      </p>
    );
  }
  const listed = oursOnly ? rewards.filter((reward) => reward.ours) : rewards;
  const options = [
    ...(oursOnly ? [] : [{ value: "", label: "Any reward" }]),
    ...listed.map((reward) => ({ value: reward.id, label: reward.title, detail: reward.ours ? "StreamWizard" : undefined })),
  ];
  const current = typeof value === "string" ? value : "";

  return (
    <div className="space-y-2">
      {options.length > 0 ? (
        <OptionPicker id={id} value={current} placeholder="Pick a reward" options={options} onChange={(next) => onChange(next || undefined)} />
      ) : (
        <p className="text-muted-foreground text-sm" data-record="true">
          No StreamWizard rewards yet.
        </p>
      )}
      <Button type="button" variant="outline" size="sm" onClick={() => setMaking(true)}>
        <Plus className="h-4 w-4" /> New StreamWizard reward
      </Button>
      <NewRewardDialog
        open={making}
        onOpenChange={setMaking}
        onCreated={(rewardId) => {
          onChange(rewardId);
          // The picker's list comes from the page; reload it so the new reward shows.
          router.refresh();
        }}
      />
    </div>
  );
}
