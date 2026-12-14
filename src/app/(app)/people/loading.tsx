import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* People (MemberList): the h1 and count, the hint line, the column header, then 44 px rows of name, role and email. */
export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-3xl flex-col gap-6">
      <SkeletonText lines={1} widths={["6rem"]} className="text-title" />
      <div className="@container flex flex-col gap-2">
        <div className="flex min-h-8 items-center">
          <SkeletonText lines={1} widths={["20rem"]} className="w-full text-sm" />
        </div>
        <div className="border-b border-line py-2">
          <SkeletonText lines={1} widths={["3rem"]} className="text-base" />
        </div>
        <div className="-mt-2 flex flex-col">
          {[[36, 28, 46], [44, 22, 52], [30, 34, 40], [40, 26, 48], [34, 30, 44], [46, 20, 50], [38, 32, 42], [32, 24, 46]].map(([a, b, c]) => (
            <div key={`${a}${b}${c}`} className="grid min-h-11 grid-cols-1 items-center gap-1 border-b border-line px-2 py-1.5 @min-[400px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] @min-[400px]:gap-4 @min-[640px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)_minmax(0,1.5fr)]">
              <Skeleton className="h-3" w={`${a * 1.6}%`} />
              <Skeleton className="hidden h-3 @min-[400px]:block" w={`${b * 2}%`} />
              <Skeleton className="hidden h-3 @min-[640px]:block" w={`${c * 1.4}%`} />
            </div>
          ))}
        </div>
      </div>
    </SkeletonGroup>
  );
}
