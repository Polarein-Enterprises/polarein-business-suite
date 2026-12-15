import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* A meeting: one centred column (back link, title and date, then the document or the notepad). */
export default function Loading() {
  return (
    <SkeletonGroup className="mx-auto flex w-full max-w-[720px] flex-col gap-4">
      <SkeletonText lines={1} widths={["6rem"]} className="text-sm" />
      <div className="pbs-skel-line text-title">
        <Skeleton w="55%" />
      </div>
      <SkeletonText lines={1} widths={["16rem"]} className="text-sm" />
      <div className="flex flex-col gap-3 pt-8">
        <Skeleton className="h-5 w-28" />
        <SkeletonText lines={6} widths={["92%", "78%", "85%", "60%", "88%", "40%"]} gap="0.75rem" />
      </div>
    </SkeletonGroup>
  );
}
