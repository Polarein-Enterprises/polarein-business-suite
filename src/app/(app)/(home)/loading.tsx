import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/*
 * Workspace (page.tsx, in the (home) group so this loading wraps only "/"): the default hub layout (src/lib/home-layout.ts) on
 * Home.tsx's grid: header with five action buttons, then My tasks L | Meetings S, Teamspaces L | Inbox S, three S widgets,
 * Recently edited L | Activity S. Same container queries, panel and row sizes as the real ones.
 */
const Panel = ({ span, title, rows, tall }: { span: string; title: string; rows: number; tall?: boolean }) => (
  <div className={`col-span-12 min-w-0 ${span}`}>
    <div className="flex h-full flex-col rounded-md border border-line bg-surface-raised">
      <div className="flex min-h-11 items-center border-b border-line px-4">
        <SkeletonText lines={1} widths={[title]} className="w-full text-md" />
      </div>
      <div className="flex flex-1 flex-col px-4 py-1">
        {Array.from({ length: rows }, (_, i) => (
          <div key={i} className={`flex items-center gap-3 border-b border-line last:border-b-0 ${tall ? "min-h-14" : "min-h-11"}`}>
            <Skeleton className="size-4 shrink-0" />
            <div className="flex min-w-0 flex-1 flex-col">
              <SkeletonText lines={1} widths={[["62%", "48%", "70%", "54%", "66%"][i % 5]]} className="text-md" />
            </div>
            <SkeletonText lines={1} widths={["3.5rem"]} className="text-sm" />
          </div>
        ))}
      </div>
    </div>
  </div>
);

const L = "@min-[640px]:col-span-12 @min-[1000px]:col-span-8";
const S = "@min-[640px]:col-span-6 @min-[1000px]:col-span-4";

export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-[1320px] flex-col gap-5">
      <header className="flex flex-col gap-3 pb-1">
        <div className="flex flex-col gap-0.5">
          <SkeletonText lines={1} widths={["16rem"]} className="text-title" />
          <SkeletonText lines={1} widths={["22rem"]} className="max-w-full text-sm" />
        </div>
        <div className="flex flex-wrap gap-2">
          {["6.5rem", "6.5rem", "8rem", "6rem", "8rem"].map((w, i) => (
            <Skeleton key={i} w={w} className="h-8 rounded-sm" />
          ))}
        </div>
      </header>
      <div className="@container">
        <div className="grid grid-cols-12 gap-4">
          <Panel span={L} title="6rem" rows={5} />
          <Panel span={S} title="8rem" rows={3} />
          <Panel span={L} title="6rem" rows={4} tall />
          <Panel span={S} title="4rem" rows={4} />
          <Panel span={S} title="7rem" rows={3} />
          <Panel span={S} title="6rem" rows={3} />
          <Panel span={S} title="6rem" rows={3} />
          <Panel span={L} title="7rem" rows={5} />
          <Panel span={S} title="5rem" rows={5} />
        </div>
      </div>
    </SkeletonGroup>
  );
}
