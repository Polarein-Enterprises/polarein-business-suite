import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Trash (TrashList): the h1, then rows of icon, title over meta, Restore and Delete forever (py-3). */
export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-2xl flex-col gap-6">
      <SkeletonText lines={1} widths={["4.5rem"]} className="text-title" />
      <div className="flex flex-col">
        {[44, 36, 52, 30].map((w) => (
          <div key={w} className="flex items-center gap-3 border-b border-line py-3">
            <Skeleton className="size-4 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col">
              <SkeletonText lines={1} widths={[`${w}%`]} className="text-base" />
              <SkeletonText lines={1} widths={["10rem"]} className="text-xs" />
            </div>
            <Skeleton className="h-7 w-16 shrink-0" />
            <Skeleton className="h-7 w-28 shrink-0" />
          </div>
        ))}
      </div>
    </SkeletonGroup>
  );
}
