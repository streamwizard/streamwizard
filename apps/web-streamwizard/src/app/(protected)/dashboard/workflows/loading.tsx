import { Skeleton } from "@repo/ui/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="mx-auto w-full max-w-7xl space-y-8" role="status" aria-label="Loading your workflows">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-8 w-40" />
          <Skeleton className="h-4 w-full max-w-lg" />
        </div>
        <Skeleton className="h-11 w-40 md:h-9" />
      </div>
      <div className="space-y-3">
        <Skeleton className="h-11 w-72 max-w-full md:h-9" />
        <Skeleton className="h-96 w-full rounded-xl" />
      </div>
    </div>
  );
}
