import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Settings (SettingsEditor): the h1, the category nav beside the main column (tabs, search, then setting rows). */
export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-5xl flex-col gap-6">
      <SkeletonText lines={1} widths={["7rem"]} className="text-title" />
      <div className="grid gap-8 min-[900px]:grid-cols-[148px_minmax(0,1fr)]">
        <div className="flex flex-col gap-0.5 text-base">
          {["5rem", "6rem", "4.5rem", "6.5rem", "5rem", "4rem"].map((w, i) => (
            <div key={i} className={i ? "flex h-8 items-center pl-3" : "flex h-8 items-center"}>
              <Skeleton className="h-3" w={w} />
            </div>
          ))}
        </div>
        <div className="flex min-w-0 flex-col gap-6">
          <div className="flex h-9 items-center gap-4 border-b border-line">
            <Skeleton className="h-3 w-14" />
            <Skeleton className="h-3 w-32" />
          </div>
          <Skeleton className="h-11 w-full min-[768px]:h-8" />
          <div className="flex flex-col">
            {["9rem", "7rem", "11rem", "8rem"].map((w) => (
              <div key={w} className="flex flex-col gap-1 border-l border-transparent py-3 pl-4">
                <SkeletonText lines={1} widths={[w]} className="text-base" />
                <SkeletonText lines={1} widths={["70%"]} className="text-sm" />
                <Skeleton className="mt-1 h-8 w-48" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </SkeletonGroup>
  );
}
