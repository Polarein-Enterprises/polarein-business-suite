import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Settings (SettingsEditor): the h1, the category nav beside the main column (tabs, search, status, then the Appearance rows). */
export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-[calc(180px+42rem)] flex-col gap-6">
      <SkeletonText lines={1} widths={["7rem"]} className="text-title" />
      <div className="grid gap-6 min-[900px]:grid-cols-[156px_minmax(0,1fr)]">
        <div className="flex flex-col gap-px">
          {["3.5rem", "5.5rem", "5rem", "3rem", "6.5rem", "5.5rem", "4rem", "3.5rem"].map((w, i) => (
            <div key={i} className="flex h-8 items-center px-2">
              <Skeleton className={i ? "h-3" : "h-2.5"} w={w} />
            </div>
          ))}
        </div>
        <div className="flex max-w-2xl min-w-0 flex-col gap-6">
          <div className="flex h-9 items-center gap-5 border-b border-line px-2">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-3 w-28" />
          </div>
          <Skeleton className="h-11 w-full min-[768px]:h-8" />
          <div className="-mt-4 h-[18px]" />
          <div className="flex flex-col border-t border-line pt-6">
            <SkeletonText lines={1} widths={["6rem"]} className="text-md" />
            <div className="mt-2 flex flex-col gap-3 py-4">
              <SkeletonText lines={2} widths={["4rem", "80%"]} className="text-sm" />
              <div className="grid grid-cols-2 gap-3 min-[520px]:grid-cols-4">
                {[0, 1, 2, 3].map((i) => (
                  <div key={i} className="flex flex-col gap-1.5">
                    <Skeleton className="aspect-[16/10] rounded-md" />
                    <SkeletonText lines={1} widths={["3rem"]} className="text-sm" />
                  </div>
                ))}
              </div>
            </div>
            {["3.5rem", "4rem", "4.5rem"].map((w) => (
              <div key={w} className="grid gap-x-8 gap-y-3 border-t border-line-faint py-4 min-[640px]:grid-cols-[minmax(0,1fr)_auto] min-[640px]:items-center">
                <SkeletonText lines={2} widths={[w, "70%"]} className="text-sm" />
                <Skeleton className="h-8 w-56" />
              </div>
            ))}
          </div>
        </div>
      </div>
    </SkeletonGroup>
  );
}
