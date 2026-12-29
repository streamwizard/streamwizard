import { Skeleton } from "@repo/ui";

/** The media page before the library is there, in the shape it will have. */
export function MediaSkeleton() {
  return (
    <div className="mx-auto w-full max-w-7xl space-y-6" aria-busy aria-label="Loading your media">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="space-y-2">
          <Skeleton className="h-7 w-24" />
          <Skeleton className="h-5 w-72 max-w-full" />
        </div>
        <Skeleton className="h-11 w-64 max-w-full md:h-9" />
      </div>
      <Skeleton className="h-11 w-full md:h-9" />
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[16rem_minmax(0,1fr)]">
        <Skeleton className="hidden h-64 lg:block" />
        <div className="grid grid-cols-1 gap-4 min-[420px]:grid-cols-2 md:grid-cols-[repeat(auto-fill,minmax(13rem,1fr))]">
          {Array.from({ length: 8 }, (_, i) => (
            <Skeleton key={i} className="h-44" />
          ))}
        </div>
      </div>
    </div>
  );
}
