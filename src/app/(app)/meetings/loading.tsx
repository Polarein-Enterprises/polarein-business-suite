import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Meetings home (MeetingsHome): the h1 and two buttons, the search box, the filter row, then a day label and rows of icon, title and meta, avatars and a chip. */
export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-4xl flex-col gap-6">
      <div className="flex items-center gap-3">
        <SkeletonText lines={1} widths={["7rem"]} className="text-title" />
        <span className="flex-1" />
        <Skeleton className="h-8 w-36" />
        <Skeleton className="h-8 w-32" />
      </div>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-11 min-[768px]:h-9" />
        <div className="flex flex-wrap gap-2">
          {[128, 96, 88, 96, 120, 200].map((w, i) => (
            <Skeleton key={i} className="h-8" w={w} />
          ))}
        </div>
      </div>
      <div className="flex flex-col gap-1">
        <SkeletonText lines={1} widths={["4rem"]} className="px-2 text-sm" />
        {[58, 44, 66, 50, 40, 62].map((w) => (
          <div key={w} className="flex items-center gap-3 px-2 py-2.5">
            <Skeleton className="size-8 shrink-0 rounded-md" />
            <div className="flex flex-1 flex-col gap-1.5">
              <Skeleton className="h-3.5" w={`${w}%`} />
              <Skeleton className="h-2.5" w={`${w / 2}%`} />
            </div>
            <Skeleton className="hidden h-6 w-16 rounded-full sm:block" />
            <Skeleton className="h-5 w-14 rounded-full" />
          </div>
        ))}
      </div>
    </SkeletonGroup>
  );
}
