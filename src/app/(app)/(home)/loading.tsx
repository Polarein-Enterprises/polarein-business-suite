import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/*
 * Workspace (page.tsx, in the (home) group so this loading wraps only "/"): the default home layout (src/lib/home-layout.ts): the
 * greeting, then Teamspaces ⅔ | Members ⅓, Recently edited ⅔ | My pages ⅓, Favorites ⅓ on Home.tsx's 12-column grid. Same container queries and
 * row padding, with text lines in the rows' own type sizes, so the rows grow with the Settings font size as the real ones do.
 */
const Heading = ({ w }: { w: string }) => (
  <div className="flex h-9 items-center">
    <SkeletonText lines={1} widths={[w]} className="w-full text-md" />
  </div>
);

/* A page or teamspace row: glyph, title (text-md) and, in a narrow column, the meta line under it (text-sm). */
const Row = ({ w, min, meta = "@min-[700px]:hidden" }: { w: string; min: string; meta?: string }) => (
  <div className={`flex items-center gap-3 border-b border-line py-2 ${min}`}>
    <span className="flex w-5 shrink-0 justify-center">
      <Skeleton className="size-4" />
    </span>
    <div className="flex min-w-0 flex-1 flex-col">
      <SkeletonText lines={1} widths={[w]} className="text-md" />
      <SkeletonText lines={1} widths={["38%"]} className={`text-sm ${meta}`} />
    </div>
  </div>
);

export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-[1040px] flex-col gap-10 min-[1440px]:max-w-none">
      <header className="flex flex-col gap-1 border-b border-line pb-4">
        <SkeletonText lines={1} widths={["8.5rem"]} className="text-title" />
        <SkeletonText lines={1} widths={["18rem"]} className="text-sm" />
        {/* The meta line wraps on phones. */}
        <SkeletonText lines={1} widths={["9rem"]} className="-mt-1 text-sm min-[640px]:hidden" />
      </header>
      <div className="@container">
      <div className="grid grid-cols-12 items-start gap-x-0 gap-y-10 @min-[720px]:gap-x-10">
        <div className="@container col-span-12 min-w-0 @min-[720px]:col-span-8">
          <Heading w="7rem" />
          <div className="hidden h-8 border-t border-line @min-[700px]:block" />
          <div className="border-t border-line">
            {["34%", "26%", "40%", "30%", "22%"].map((w) => (
              <Row key={w} w={w} min="min-h-14" meta="" />
            ))}
          </div>
        </div>
        <div className="@container col-span-12 min-w-0 @min-[720px]:col-span-4">
          <Heading w="5rem" />
          {/* The hint wraps to two lines in the side column. */}
          <div className="flex min-h-8 flex-col justify-center">
            <SkeletonText lines={1} widths={["80%"]} className="w-full text-sm" />
            <SkeletonText lines={1} widths={["50%"]} className="hidden w-full text-sm min-[1024px]:flex" />
          </div>
          <div className="mt-2 border-b border-line py-2">
            <SkeletonText lines={1} widths={["3rem"]} className="text-sm" />
          </div>
          {["60%", "48%", "66%", "52%", "58%", "44%"].map((w) => (
            <div key={w} className="grid min-h-11 grid-cols-1 items-center border-b border-line px-2 py-1.5 @min-[400px]:grid-cols-[minmax(0,1.3fr)_minmax(0,1fr)] @min-[400px]:gap-4">
              <SkeletonText lines={1} widths={[w]} className="text-base" />
              <SkeletonText lines={1} widths={["45%"]} className="text-sm @min-[400px]:text-base" />
            </div>
          ))}
        </div>
        <div className="@container col-span-12 min-w-0 @min-[720px]:col-span-8">
          <Heading w="8.5rem" />
          <div className="border-t border-line">
            {["42%", "30%", "36%", "28%", "46%"].map((w) => (
              <Row key={w} w={w} min="min-h-11" />
            ))}
          </div>
        </div>
        {["5rem", "5.5rem"].map((h) => (
          <div key={h} className="@container col-span-12 min-w-0 @min-[720px]:col-span-4">
            <Heading w={h} />
            <div className="border-t border-line">
              {["58%", "44%", "52%"].map((w) => (
                <Row key={w} w={w} min="min-h-11" meta="hidden" />
              ))}
            </div>
          </div>
        ))}
      </div>
      </div>
    </SkeletonGroup>
  );
}
