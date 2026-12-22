"use client";

import { useId, useState } from "react";
import { useRouter } from "next/navigation";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { Checkbox } from "@repo/ui/components/ui/checkbox";
import { Label } from "@repo/ui/components/ui/label";
import { dismissProposalAction, takeProposalAction, type ShownProposal } from "@/actions/cms/proposals";
import { PersonName } from "@/components/content/person-name";
import { ContentChanges } from "@/components/content/revisions/content-changes";
import { LocalTime } from "@/components/shared/local-time";
import {
  ResponsiveDialog,
  ResponsiveDialogContent,
  ResponsiveDialogDescription,
  ResponsiveDialogFooter,
  ResponsiveDialogHeader,
  ResponsiveDialogTitle,
} from "@/components/shared/responsive-dialog";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { MovePost } from "@/hooks/use-discard-changes";
import type { ReplaceDraft } from "@/hooks/use-draft-replacement";
import type { CmsProposal } from "@/types/cms";

export interface ProposalDialogProps {
  proposal: CmsProposal;
  shown: ShownProposal;
  goesLiveAt: string | null;
  move: MovePost;
  replaceDraft: ReplaceDraft;
  onClose: () => void;
  onDecided: () => void;
}

/** A change an AI agent proposed, next to the text as it is now. */
export function ProposalDialog({ proposal, shown, goesLiveAt, move, replaceDraft, onClose, onDecided }: ProposalDialogProps) {
  const uid = useId();
  const router = useRouter();
  const [replaceNewer, setReplaceNewer] = useState(false);
  const [pending, start] = useActionTransition();
  const { clashes, contentVersion } = shown;

  const take = () => {
    onClose();
    replaceDraft("proposal", async () => {
      const result = await move((lockVersion) =>
        takeProposalAction({ id: proposal.id, lockVersion, contentVersion, replaceNewer }),
      );
      if (!result || result.lockVersion === null) {
        toast.error(result?.error ?? "Couldn't save your last changes, so nothing was taken over.");
        return null;
      }
      toast.success("Change taken over. The text it replaced is under Revisions.");
      for (const note of result.notes) toast.warning(note);
      return result.lockVersion;
    });
  };

  const dismiss = () =>
    start(async () => {
      const { error } = await dismissProposalAction(proposal.id);
      if (error) {
        toast.error(error);
        // Often because someone else decided: the page then has one less.
        router.refresh();
        return onClose();
      }
      toast.success("Change dismissed. Your draft is the same.");
      onDecided();
    });

  return (
    <ResponsiveDialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <ResponsiveDialogContent className="flex max-h-[85dvh] flex-col sm:max-w-3xl">
        <ResponsiveDialogHeader>
          <ResponsiveDialogTitle>Proposed change</ResponsiveDialogTitle>
          <ResponsiveDialogDescription>
            <PersonName person={proposal.owner} agent={proposal.agent} /> · <LocalTime iso={proposal.createdAt} />
          </ResponsiveDialogDescription>
        </ResponsiveDialogHeader>
        <div className="space-y-4 md:min-h-0 md:flex-1 md:overflow-y-auto">
          {proposal.note && <p className="text-sm break-words">“{proposal.note}”</p>}
          {shown.older && (
            <div className="space-y-2 rounded-lg border p-3 text-sm">
              <p>
                {clashes.length === 0
                  ? "This was made on an older version of the text. What was written since stays."
                  : "This was made on an older version of the text. These parts changed since, and stay as they are now:"}
              </p>
              {clashes.length > 0 && (
                <>
                  <ul className="list-disc pl-5">
                    {clashes.map((clash) => (
                      <li key={clash}>{clash}</li>
                    ))}
                  </ul>
                  <div className="flex min-h-11 items-center gap-2 md:min-h-0">
                    <Checkbox
                      id={`${uid}-replace`}
                      checked={replaceNewer}
                      onCheckedChange={(checked) => setReplaceNewer(checked === true)}
                      disabled={pending}
                    />
                    <Label htmlFor={`${uid}-replace`}>Replace these parts too</Label>
                  </div>
                </>
              )}
            </div>
          )}
          {shown.diff.changed ? (
            <ContentChanges diff={shown.diff} guide={shown.guide} names={shown.names} images={shown.images} />
          ) : (
            <p className="text-sm text-muted-foreground">Your draft says all of this already.</p>
          )}
          {goesLiveAt && (
            <p className="text-sm text-muted-foreground">
              This post is scheduled, so what you take over goes live on <LocalTime iso={goesLiveAt} />.
            </p>
          )}
        </div>
        <ResponsiveDialogFooter>
          <Button variant="outline" className="h-11 md:h-9" onClick={dismiss} disabled={pending}>
            Dismiss
          </Button>
          <Button
            className="h-11 md:h-9"
            onClick={take}
            disabled={pending || !shown.diff.changed || !(shown.canKeep || replaceNewer)}
          >
            {pending ? "One moment…" : "Take over"}
          </Button>
        </ResponsiveDialogFooter>
      </ResponsiveDialogContent>
    </ResponsiveDialog>
  );
}
