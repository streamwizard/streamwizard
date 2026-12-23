"use client";

import Link from "next/link";
import { Ban, Check, ExternalLink, EyeOff, Trash2 } from "lucide-react";
import { toast } from "sonner";
import type { ReaderCommentForReview } from "@repo/supabase/queries/reader-comments/admin";
import { Badge, Button, Card, CardContent } from "@repo/ui";
import { moderateReaderCommentAction, setReaderBlockedAction } from "@/actions/reader-comments/reader-comments";
import { ConfirmButton } from "@/components/content/confirm-button";
import { LocalTime } from "@/components/shared/local-time";
import { useActionTransition } from "@/hooks/use-action-transition";
import type { ActionResult } from "@/lib/actions/action-error";

export interface ReaderCommentRow extends ReaderCommentForReview {
  /** The post on the site, when its comments show there. */
  liveUrl: string | null;
}

type Status = "waiting" | "visible" | "hidden";

const APPROVE: Record<Status, { label: string; done: string }> = {
  waiting: { label: "Approve", done: "Approved. Their next comments show right away." },
  // Only offered on a reported one.
  visible: { label: "Keep it", done: "Kept. The reports are closed." },
  hidden: { label: "Show it", done: "Back on the site. Their next comments show right away." },
};

function ReaderComment({ comment }: { comment: ReaderCommentRow }) {
  const [pending, start] = useActionTransition();
  const status = comment.status as Status;
  const name = comment.name ?? "This reader";

  const run = (job: () => Promise<ActionResult>, done: string) =>
    start(async () => {
      const result = await job();
      if (result.error) toast.error(result.error);
      else toast.success(done);
    });
  const decide = (action: "approve" | "hide" | "delete", done: string) =>
    run(() => moderateReaderCommentAction({ id: comment.id, action, expected: status, postedAt: comment.posted_at }), done);

  return (
    <li>
      <Card className="py-4">
        <CardContent className="space-y-3 px-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
            <Link href={`/users/${comment.user_id}`} className="font-medium underline-offset-4 hover:underline">
              <bdi>{comment.name ?? "No Twitch name"}</bdi>
            </Link>
            <span className="text-muted-foreground">on</span>
            <Link href={`/content/${comment.content_id}`} className="min-w-0 break-words underline-offset-4 hover:underline">
              {comment.title?.trim() || "Untitled"}
            </Link>
            {comment.liveUrl && (
              <a
                href={`${comment.liveUrl}#comments`}
                target="_blank"
                rel="noopener noreferrer"
                className="text-muted-foreground hover:text-foreground"
                aria-label="Open the post on the site"
              >
                <ExternalLink className="size-3.5" aria-hidden />
              </a>
            )}
            <LocalTime iso={comment.posted_at} className="text-muted-foreground" />
            {comment.open_reports > 0 && (
              <Badge variant="destructive">
                {comment.open_reports} report{comment.open_reports === 1 ? "" : "s"}
              </Badge>
            )}
            {!comment.live_slug && <Badge variant="outline">Comments are off there</Badge>}
          </div>
          {/* A stranger's text: shown as typed, never as HTML or links. */}
          <p dir="auto" className="overflow-hidden text-sm [overflow-wrap:anywhere] whitespace-pre-wrap">
            {comment.body}
          </p>
          <div className="flex flex-wrap items-center gap-2">
            {(status !== "visible" || comment.open_reports > 0) && (
              <Button className="h-11 md:h-8" size="sm" disabled={pending} onClick={() => decide("approve", APPROVE[status].done)}>
                <Check aria-hidden />
                {APPROVE[status].label}
              </Button>
            )}
            {status !== "hidden" && (
              <Button
                variant="secondary"
                size="sm"
                className="h-11 md:h-8"
                disabled={pending}
                onClick={() => decide("hide", "Hidden. Their next comment waits for you.")}
              >
                <EyeOff aria-hidden />
                Hide
              </Button>
            )}
            <ConfirmButton
              title="Delete this comment?"
              description="You can't undo this. Hide it instead if you might want it back."
              onConfirm={() => decide("delete", "Deleted. Their next comment waits for you.")}
            >
              <Button variant="ghost" size="sm" className="h-11 md:h-8" disabled={pending}>
                <Trash2 aria-hidden />
                Delete
              </Button>
            </ConfirmButton>
            <ConfirmButton
              title={`Block ${name} from commenting?`}
              description="All their comments leave the site and they can't write or report any. The rest of their account keeps working. You can lift it under Blocked readers."
              confirmLabel="Block"
              cancelLabel="Don't block"
              onConfirm={() =>
                run(() => setReaderBlockedAction({ userId: comment.user_id, blocked: true }), "Blocked. Their comments are off the site.")
              }
            >
              <Button variant="ghost" size="sm" className="h-11 md:h-8" disabled={pending}>
                <Ban aria-hidden />
                Block
              </Button>
            </ConfirmButton>
          </div>
        </CardContent>
      </Card>
    </li>
  );
}

export function ReaderCommentsList({ comments }: { comments: ReaderCommentRow[] }) {
  return (
    <ul className="flex flex-col gap-3">
      {comments.map((comment) => (
        <ReaderComment key={comment.id} comment={comment} />
      ))}
    </ul>
  );
}
