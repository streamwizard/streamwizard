"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Bot } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@repo/ui/components/ui/button";
import { showProposalAction, type ShownProposal } from "@/actions/cms/proposals";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { MovePost } from "@/hooks/use-discard-changes";
import type { ReplaceDraft } from "@/hooks/use-draft-replacement";
import type { CmsProposal } from "@/types/cms";
import { ProposalDialog } from "./proposal-dialog";

export interface ProposedChangesProps {
  proposals: CmsProposal[];
  /** The queue every save of this post goes through. */
  saving: { flush: () => Promise<boolean>; move: MovePost };
  /** Opens a new editor on the text a change went into. */
  replaceDraft: ReplaceDraft;
  /** When a scheduled post goes live. */
  goesLiveAt: string | null;
  disabled: boolean;
  /** The post takes no changes now, so an open one goes out of the way too. */
  readOnly: boolean;
}

/** Says that an AI agent proposed changes to this post, and opens them one by one. */
export function ProposedChanges({ proposals, saving, replaceDraft, goesLiveAt, disabled, readOnly }: ProposedChangesProps) {
  const [open, setOpen] = useState<{ proposal: CmsProposal; shown: ShownProposal } | null>(null);
  const router = useRouter();
  const [pending, start] = useActionTransition();
  // One that was decided on can still be in the list until the page has the new one.
  const [decided, setDecided] = useState<string[]>([]);
  const waiting = proposals.filter((proposal) => !decided.includes(proposal.id));
  const next = waiting[0];

  const show = (proposal: CmsProposal) =>
    start(async () => {
      // Saved first, so the comparison has it and taking the change over can't lose it.
      if (!(await saving.flush())) return void toast.error("Save first: the change is compared with the saved draft.");
      const { error, proposal: shown } = await showProposalAction(proposal.id);
      if (!shown) {
        router.refresh();
        return void toast.error(error ?? "Couldn't load the change. Try again?");
      }
      setOpen({ proposal, shown });
    });

  return (
    <>
      {next && (
        <Button
          variant="secondary"
          size="sm"
          className="h-11 rounded-full text-xs md:h-6 md:px-2.5"
          onClick={() => show(next)}
          disabled={pending || disabled || readOnly}
        >
          <Bot aria-hidden />
          {waiting.length} proposed {waiting.length === 1 ? "change" : "changes"}
        </Button>
      )}
      {open && !readOnly && (
        <ProposalDialog
          // Looking again after newer text came in is a new look.
          key={`${open.proposal.id}-${open.shown.contentVersion}`}
          {...open}
          goesLiveAt={goesLiveAt}
          move={saving.move}
          replaceDraft={replaceDraft}
          onClose={() => setOpen(null)}
          onDecided={() => {
            setDecided((ids) => [...ids, open.proposal.id]);
            setOpen(null);
          }}
        />
      )}
    </>
  );
}
