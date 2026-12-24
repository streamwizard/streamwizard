import { Skeleton } from "@repo/ui/components/ui/skeleton";

export default function Loading() {
  return (
    <div className="space-y-3" role="status" aria-label="Loading this server">
      <Skeleton className="h-5 w-40" />
      <Skeleton className="h-[74px] w-full rounded-xl" />
      <Skeleton className="h-[74px] w-full rounded-xl" />
    </div>
  );
}
