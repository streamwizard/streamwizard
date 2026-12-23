"use client";

import { Button, Input, Label, Switch, Textarea } from "@repo/ui";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { useActionTransition } from "@/hooks/use-action-transition";
import { toast } from "sonner";
import { setMakerShown, shareWorkflow, stopSharing } from "@/actions/workflows/share";
import { requestOrFail } from "@/lib/actions/guard-request";
import type { ShareStatus } from "@/lib/workflows/share-status";

type ShareFormProps = {
  workflowId: string;
  /** The version the page previews. */
  version: number;
  name: string;
  description: string;
  showMaker: boolean;
  /** The maker's Twitch name. */
  makerName: string | null;
  status: ShareStatus | null;
  /** Why it can't be sent now, or null. */
  blocked: string | null;
};

const LIVE: readonly (ShareStatus | null)[] = ["live", "live_change_waiting", "live_change_refused"];

/** What the library shows with the workflow, and the button that sends it for review. */
export function ShareForm({ workflowId, version, status, blocked, makerName, ...saved }: ShareFormProps) {
  const router = useRouter();
  const [name, setName] = useState(saved.name);
  const [description, setDescription] = useState(saved.description);
  const [showMaker, setShowMaker] = useState(saved.showMaker);
  const [pending, startTransition] = useActionTransition();
  const shared = status !== null && status !== "refused";

  const run = (action: () => Promise<{ error: string | null }>, done: string, onError?: () => void) =>
    startTransition(async () => {
      const { error } = await requestOrFail(
        action,
        (error) => ({ error }),
        "StreamWizard didn't answer. What you typed is still here, so check your connection and try again.",
      );
      if (error) {
        toast.error(error);
        onError?.();
        return;
      }
      toast.success(done);
      router.refresh();
    });

  // Once it's shared the switch works right away. Before that it goes along with the rest.
  const toggleMaker = (next: boolean) => {
    setShowMaker(next);
    if (shared) run(() => setMakerShown(workflowId, next), next ? "Your name shows with it." : "Your name is gone from it.", () => setShowMaker(!next));
  };

  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault();
        run(() => shareWorkflow({ workflowId, version, name, description, showMaker }), "Sent. We'll take a look before it goes in the library.");
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="share-name">Name</Label>
        <Input id="share-name" value={name} maxLength={100} required onChange={(event) => setName(event.target.value)} />
      </div>
      <div className="space-y-2">
        <Label htmlFor="share-description">What does it do?</Label>
        <Textarea
          id="share-description"
          value={description}
          maxLength={500}
          minLength={10}
          required
          placeholder="Thanks a raider in chat and shows their name on stream."
          onChange={(event) => setDescription(event.target.value)}
        />
      </div>
      <div className="flex items-start justify-between gap-4">
        <div className="space-y-1">
          <Label htmlFor="share-maker">Show my Twitch name</Label>
          <p className="text-muted-foreground text-sm">{showMaker && makerName ? `Everyone sees that ${makerName} made it.` : "Nobody sees who made it, except us."}</p>
        </div>
        <Switch id="share-maker" checked={showMaker} disabled={pending} onCheckedChange={toggleMaker} />
      </div>
      {blocked && <p className="text-sm text-amber-700 dark:text-amber-400">{blocked}</p>}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || blocked !== null}>
          {shared ? "Send this version for review" : "Send for review"}
        </Button>
        {shared && (
          <Button type="button" variant="outline" disabled={pending} onClick={() => run(() => stopSharing(workflowId), "Not shared anymore.")}>
            {LIVE.includes(status) ? "Take it out of the library" : "Don't share it after all"}
          </Button>
        )}
      </div>
    </form>
  );
}
