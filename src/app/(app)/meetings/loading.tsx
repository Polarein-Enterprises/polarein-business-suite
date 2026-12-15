import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Meetings home (MeetingsHome): the h1 and three buttons, the search box, the filter row, then section heads and rows of time, title, meta, chip, with the rail beside them. */
const row = (w: number) => (
  <div key={w} className="flex items-center gap-3 px-2 py-2.5">
    <div className="hidden w-20 shrink-0 flex-col gap-1.5 sm:flex">
      <Skeleton className="h-3.5 w-12" />
      <Skeleton className="h-2.5 w-10" />
    </div>
    <div className="flex flex-1 flex-col gap-1.5">
      <Skeleton className="h-3.5" w={`${w}%`} />
      <Skeleton className="h-2.5" w={`${w / 2}%`} />
    </div>
    <Skeleton className="h-5 w-20 rounded-full" />
  </div>
);

export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-[1120px] flex-col gap-6">
      <div className="flex items-center gap-3">
        <SkeletonText lines={1} widths={["7rem"]} className="text-title" />
        <span className="flex-1" />
        <Skeleton className="hidden h-8 w-32 sm:block" />
        <Skeleton className="h-8 w-24" />
        <Skeleton className="h-8 w-36" />
      </div>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-11 min-[768px]:h-9" />
        <div className="flex flex-wrap gap-2">
          {[128, 104, 112, 112, 200, 120].map((w, i) => (
            <Skeleton key={i} className="h-8" w={w} />
          ))}
        </div>
      </div>
      <div className="grid items-start gap-10 min-[1024px]:grid-cols-[minmax(0,1fr)_280px] min-[1024px]:gap-12">
        <div className="flex min-w-0 flex-col gap-8">
          <div className="flex flex-col gap-1">
            <SkeletonText lines={1} widths={["4rem"]} className="px-2 text-md" />
            {[58, 44].map(row)}
          </div>
          <div className="flex flex-col gap-1">
            <SkeletonText lines={1} widths={["5rem"]} className="px-2 text-md" />
            {[66, 50, 40, 62, 48].map(row)}
          </div>
        </div>
        <div className="hidden flex-col gap-4 min-[1024px]:flex">
          <SkeletonText lines={1} widths={["8rem"]} className="px-2 text-md" />
          <SkeletonText lines={5} className="px-2 text-base" />
        </div>
      </div>
    </SkeletonGroup>
  );
}
