import { Skeleton } from "@repo/ui/components/ui/skeleton";

/** The builder's shape: its header, a few cards down the canvas, and the panel on the right. */
export default function Loading() {
  return (
    <div className="flex h-full w-full flex-col" role="status" aria-label="Opening your workflow">
      <div className="flex items-center gap-3 border-b px-4 py-3">
        <Skeleton className="h-9 w-9" />
        <Skeleton className="h-9 w-64" />
        <Skeleton className="ml-auto h-9 w-40" />
      </div>
      <div className="flex min-h-0 flex-1">
        <div className="flex flex-1 flex-col items-center gap-14 pt-16">
          <Skeleton className="h-[76px] w-[280px] rounded-xl" />
          <Skeleton className="h-[76px] w-[280px] rounded-xl" />
          <Skeleton className="h-[76px] w-[280px] rounded-xl" />
        </div>
        <div className="hidden w-[360px] space-y-4 border-l p-4 lg:block">
          <Skeleton className="h-5 w-32" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
          <Skeleton className="h-9 w-full" />
        </div>
      </div>
    </div>
  );
}
