"use client";

import { useState } from "react";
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
  AlertDialogTrigger,
  Badge,
  Button,
} from "@repo/ui";
import { deleteReaderCommentAction, reportReaderCommentAction } from "@/actions/reader-comments/reader-comments";
import { formatDate } from "@/lib/format";
import type { ReaderComment } from "@/schemas/reader-comments";
import type { ActionResponse } from "@/types/actions";

const OWN_STATES = {
  waiting: "Waiting for approval. Only you can see this.",
  hidden: "We took this one down. Only you can see it.",
};

/** A quiet text button that asks before it does something. */
function AskFirst({
  label,
  title,
  description,
  cancel,
  onConfirm,
}: {
  label: string;
  title: string;
  description: string;
  cancel: string;
  onConfirm: () => Promise<void>;
}) {
  const [pending, setPending] = useState(false);
  const confirm = async () => {
    setPending(true);
    try {
      await onConfirm();
    } catch {
      toast.error("That didn't reach us. Try again?");
    } finally {
      setPending(false);
    }
  };
  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          disabled={pending}
          className="-mx-3 min-h-11 text-muted-foreground sm:min-h-8"
        >
          {label}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{cancel}</AlertDialogCancel>
          <AlertDialogAction onClick={() => void confirm()}>{label}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

/**
 * One comment. The name and the text come from a stranger: React writes them
 * as plain text (no HTML, no links), long words break, a right-to-left text or
 * name keeps to itself, and marks piled up on a letter are cut off at its box.
 */
export function CommentItem({
  comment,
  canReport,
  onDeleted,
}: {
  comment: ReaderComment;
  canReport: boolean;
  onDeleted: () => void;
}) {
  const [reported, setReported] = useState(false);
  const run = async (job: Promise<ActionResponse>, done: () => void) => {
    const result = await job;
    if (result.success) done();
    else toast.error(result.error);
  };

  return (
    <li>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
        <bdi className="max-w-full truncate font-medium text-foreground">{comment.name}</bdi>
        {comment.team && <Badge variant="secondary">StreamWizard team</Badge>}
        <time dateTime={comment.posted_at} className="text-muted-foreground">
          {formatDate(comment.posted_at)}
        </time>
      </div>
      <p dir="auto" className="mt-2 overflow-hidden leading-7 whitespace-pre-wrap text-foreground/90 [overflow-wrap:anywhere]">
        {comment.body}
      </p>
      {comment.state !== "visible" && <p className="mt-2 text-sm text-muted-foreground">{OWN_STATES[comment.state]}</p>}
      {comment.mine ? (
        <AskFirst
          label="Delete"
          title="Delete your comment?"
          description="It's gone for good. You can always write a new one."
          cancel="Keep it"
          onConfirm={() => run(deleteReaderCommentAction(comment.id), onDeleted)}
        />
      ) : reported ? (
        <p role="status" className="mt-2 text-sm text-muted-foreground">
          Reported. We&apos;ll take a look.
        </p>
      ) : (
        canReport && (
          <AskFirst
            label="Report"
            title="Report this comment?"
            description="For spam, insults or someone's private details. We read it and decide. The writer won't know it was you."
            cancel="Never mind"
            onConfirm={() => run(reportReaderCommentAction(comment.id), () => setReported(true))}
          />
        )
      )}
    </li>
  );
}
