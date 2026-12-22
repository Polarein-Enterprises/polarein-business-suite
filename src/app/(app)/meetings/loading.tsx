import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Meetings home (MeetingsHome): h1 with the view switch and New meeting, search, tabs, the filter chips, then a date column beside cards, with the rail on the right. */
const card = (w: number) => (
  <div key={w} className="flex items-center gap-4 rounded-md bg-surface py-3.5 pr-3 pl-4">
    <div className="flex w-[88px] shrink-0 flex-col gap-1.5 max-sm:hidden">
      <Skeleton className="h-4 w-12" />
      <Skeleton className="h-3 w-14" />
    </div>
    <div className="flex flex-1 flex-col gap-2">
      <Skeleton className="h-4" w={`${w}%`} />
      <Skeleton className="h-3" w={`${w / 2}%`} />
    </div>
    <Skeleton className="h-8 w-20 max-sm:w-16" />
  </div>
);

const day = (cards: number[]) => (
  <div className="flex gap-4">
    <div className="flex w-14 shrink-0 flex-col items-center gap-1.5 pt-2 max-sm:hidden">
      <Skeleton className="h-3 w-8" />
      <Skeleton className="size-10 rounded-full" />
    </div>
    <div className="flex min-w-0 flex-1 flex-col gap-2">{cards.map(card)}</div>
  </div>
);

export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-[1120px] flex-col gap-6">
      <div className="flex items-center gap-3">
        <SkeletonText lines={1} widths={["7rem"]} className="text-title" />
        <span className="flex-1" />
        <Skeleton className="h-9 w-24 rounded-full sm:w-36" />
        <Skeleton className="h-8 w-36" />
      </div>
      <Skeleton className="h-11 min-[768px]:h-10" />
      <div className="flex gap-3 border-b border-line pb-3">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-4 w-12" />
      </div>
      <div className="flex gap-2 overflow-hidden">
        {[96, 128, 116, 150, 100, 130, 120].map((w, i) => (
          <Skeleton key={i} className="h-9 shrink-0" w={w} />
        ))}
      </div>
      <div className="grid items-start gap-x-12 gap-y-6 min-[1024px]:grid-cols-[minmax(0,1fr)_300px]">
        <div className="flex min-w-0 flex-col gap-6">
          {day([58, 44])}
          {day([66, 50, 40])}
        </div>
        <div className="hidden flex-col gap-4 min-[1024px]:flex">
          <SkeletonText lines={1} widths={["8rem"]} className="text-md" />
          <SkeletonText lines={5} className="text-base" />
        </div>
      </div>
    </SkeletonGroup>
  );
}
