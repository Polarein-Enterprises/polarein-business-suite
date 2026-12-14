import { SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Present (src/components/page/Present.tsx): the full-screen stage with the title and a few lines, the key bar below. */
export default function Loading() {
  return (
    <SkeletonGroup className="fixed inset-0 flex flex-col bg-canvas">
      <div className="flex-1 overflow-hidden" style={{ padding: "8vh 6vw 4vh" }}>
        <div className="mx-auto max-w-[960px]" style={{ fontSize: "clamp(20px, 1.6vw + 8px, 28px)", lineHeight: 1.5 }}>
          <div style={{ fontSize: "2.6em", lineHeight: 1.1, marginBottom: "0.6em" }}>
            <SkeletonText lines={1} widths={["55%"]} />
          </div>
          <SkeletonText lines={5} />
        </div>
      </div>
      <div className="flex h-11 items-center gap-4 px-6 text-sm">
        <SkeletonText lines={1} widths={["2rem"]} className="w-8" />
        <SkeletonText lines={1} widths={["4rem"]} className="ml-auto w-16" />
      </div>
    </SkeletonGroup>
  );
}
