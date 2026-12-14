import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* A public link page (page.tsx): the "Shared from PBS" bar, then the 720 px column with the 32 px title and the body. */
export default function Loading() {
  return (
    <SkeletonGroup className="min-h-dvh bg-canvas">
      <div className="flex h-10 items-center justify-between border-b border-line px-4 text-sm">
        <SkeletonText lines={1} widths={["7rem"]} className="w-28" />
        <SkeletonText lines={1} widths={["5rem"]} className="w-20" />
      </div>
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6 px-4 pt-10 pb-24 sm:px-6">
        <div className="flex h-10 items-center">
          <Skeleton className="h-5 w-1/2" />
        </div>
        <SkeletonText lines={8} className="text-md" gap="4px" />
      </div>
    </SkeletonGroup>
  );
}
