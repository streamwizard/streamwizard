import { Button, Skeleton } from "@repo/ui";

export function CommentsPlaceholder() {
  return (
    <div aria-hidden className="space-y-8">
      <Skeleton className="h-28 w-full" />
      <div className="space-y-2">
        <Skeleton className="h-4 w-40" />
        <Skeleton className="h-4 w-full" />
        <Skeleton className="h-4 w-2/3" />
      </div>
    </div>
  );
}

export function CommentsFailed({ onRetry }: { onRetry: () => void }) {
  return (
    <div role="alert" className="flex flex-wrap items-center gap-4 text-sm text-muted-foreground">
      Couldn&apos;t load the comments.
      <Button variant="outline" className="min-h-11 sm:min-h-9" onClick={onRetry}>
        Try again
      </Button>
    </div>
  );
}
