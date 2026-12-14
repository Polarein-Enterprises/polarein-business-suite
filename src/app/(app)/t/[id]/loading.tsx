import { Skeleton, SkeletonGroup, SkeletonRow, SkeletonText } from "@/components/ui/Skeleton";

/* A teamspace (page.tsx): breadcrumb, cover band, icon and title, Overview, Pages, and the team list beside them. */
function Section({ w, children }: { w: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-3 border-t border-line pt-5">
      <div className="flex min-h-7 items-center">
        <SkeletonText lines={1} widths={[w]} className="w-full text-md" />
      </div>
      {children}
    </div>
  );
}

export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-[1080px] flex-col gap-6">
      <SkeletonText lines={1} widths={["12rem"]} className="text-sm" />
      <div className="flex flex-col gap-3">
        <Skeleton className="h-[180px] w-full rounded-md min-[768px]:h-[240px]" />
        <div className="flex items-center gap-3">
          <Skeleton className="size-10 shrink-0 rounded-full" />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <SkeletonText lines={1} widths={["14rem"]} className="text-title" />
            <SkeletonText lines={1} widths={["9rem"]} className="text-sm" />
          </div>
        </div>
      </div>
      <div className="grid gap-8 min-[1180px]:grid-cols-[minmax(0,1fr)_300px] min-[1180px]:gap-12">
        <div className="flex min-w-0 flex-col gap-8">
          <Section w="5.5rem">
            <SkeletonText lines={3} className="text-base" />
            <div className="grid grid-cols-[88px_minmax(0,1fr)] gap-x-4 gap-y-2 text-base">
              {["40%", "32%", "56%", "28%"].map((w) => (
                <div key={w} className="contents">
                  <SkeletonText lines={1} widths={["3.5rem"]} />
                  <SkeletonText lines={1} widths={[w]} />
                </div>
              ))}
            </div>
          </Section>
          <Section w="7.5rem">
            <SkeletonText lines={1} widths={["60%"]} className="text-base" />
            <Skeleton className="h-1.5 w-full" />
          </Section>
          <Section w="4rem">
            <div>
              {[38, 30, 44, 26, 34].map((w) => (
                <SkeletonRow key={w} h="h-(--row-table)" title={`${w}%`} meta="5rem" />
              ))}
            </div>
          </Section>
        </div>
        <div className="flex min-w-0 flex-col gap-8">
          <Section w="4.5rem">
            <div>
              {[56, 44, 62, 50].map((w) => (
                <div key={w} className="flex h-11 items-center gap-3">
                  <Skeleton className="size-7 shrink-0 rounded-full" />
                  <Skeleton className="h-3" w={`${w}%`} />
                </div>
              ))}
            </div>
          </Section>
        </div>
      </div>
    </SkeletonGroup>
  );
}
