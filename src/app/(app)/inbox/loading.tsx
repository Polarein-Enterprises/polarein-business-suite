import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Inbox (InboxList): the h1 and Mark all as read, the filter tabs, a day label, then rows of avatar, sentence and snippet, time. */
export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-3xl flex-col">
      <div className="flex items-center justify-between pb-3">
        <SkeletonText lines={1} widths={["5rem"]} className="text-title" />
        <Skeleton className="h-7 w-32" />
      </div>
      <div className="flex h-10 items-center gap-4 border-b border-line">
        {[28, 48, 60, 72, 56].map((w) => (
          <Skeleton key={w} className="h-3" w={`${w}px`} />
        ))}
      </div>
      <Skeleton className="mt-6 mb-2 h-2.5 w-12" />
      <div className="-mx-2 flex flex-col">
        {[64, 52, 70, 48, 58].map((w) => (
          <div key={w} className="flex items-start gap-3 py-3 pr-3 pl-4">
            <Skeleton className="size-8 shrink-0 rounded-full" />
            <div className="flex flex-1 flex-col gap-2 pt-1">
              <Skeleton className="h-3" w={`${w}%`} />
              <Skeleton className="h-2.5" w={`${w - 20}%`} />
            </div>
            <Skeleton className="mt-1 h-2.5 w-12 shrink-0" />
          </div>
        ))}
      </div>
    </SkeletonGroup>
  );
}
