import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Templates (TemplatesView): the h1, search and filters, then sections of rows (icon, name, description, meta, buttons). */
export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-3xl flex-col gap-6">
      <SkeletonText lines={1} widths={["8rem"]} className="text-title" />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <Skeleton className="h-11 min-w-56 flex-1 min-[768px]:h-8" />
        <Skeleton className="h-8 w-64" />
      </div>
      {[3, 2].map((n, s) => (
        <div key={s} className="flex flex-col gap-3">
          <SkeletonText lines={1} widths={["8rem"]} className="text-md" />
          <div className="grid gap-3 min-[640px]:grid-cols-2">
            {Array.from({ length: n }, (_, i) => (
              <div key={i} className="flex flex-col gap-3 rounded-md border border-line bg-surface-raised p-4 shadow-xs">
                <div className="flex items-start gap-3">
                  <Skeleton className="mt-1 size-4 shrink-0" />
                  <div className="flex min-w-0 flex-1 flex-col gap-0.5">
                    <SkeletonText lines={1} widths={[`${46 + ((i * 13) % 20)}%`]} className="text-base" />
                    <SkeletonText lines={1} widths={["82%"]} className="text-sm" />
                  </div>
                </div>
                <div className="flex items-center gap-1">
                  <SkeletonText lines={1} widths={["40%"]} className="min-w-0 flex-1 text-sm" />
                  <Skeleton className="h-7 w-28 shrink-0" />
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
    </SkeletonGroup>
  );
}
