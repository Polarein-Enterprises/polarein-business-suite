import { PersonSkeleton } from "@/components/people/PersonPanel";
import { SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* One person (page.tsx): the breadcrumb, then PersonDetails' shape with its h1. */
export default function Loading() {
  return (
    <SkeletonGroup label="" className="flex max-w-3xl flex-col gap-6">
      <SkeletonText lines={1} widths={["10rem"]} className="text-sm" />
      <PersonSkeleton />
    </SkeletonGroup>
  );
}
