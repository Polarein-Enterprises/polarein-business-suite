import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";

/* A settings page loading inside the shell (layout.tsx keeps the nav and heading): a few label-and-field rows. */
export default function Loading() {
  return (
    <SkeletonGroup className="flex flex-col gap-6">
      {["8rem", "6rem", "10rem", "7rem"].map((w, i) => (
        <div key={i} className="flex flex-col gap-2">
          <Skeleton className="h-3" w={w} />
          <Skeleton className="h-8 w-full max-w-md" />
        </div>
      ))}
    </SkeletonGroup>
  );
}
