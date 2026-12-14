import { EditorSkeleton, Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/*
 * A page (PageView): the breadcrumb bar, then the 720 px column with the title and the editor's first lines. The route
 * can't tell a table from a page before it loads, so tables get this too; TableSkeleton is for the table view itself.
 */
export default function Loading() {
  return (
    <SkeletonGroup className="flex flex-col">
      <div className="mx-auto flex min-h-8 w-full max-w-[720px] items-center gap-2">
        {/* The crumbs wrap to a second line on phones, beside the page buttons. */}
        <div className="flex flex-1 flex-col gap-1.5">
          <SkeletonText lines={1} widths={["13rem"]} className="text-sm" />
          <SkeletonText lines={1} widths={["7rem"]} className="text-sm min-[640px]:hidden" />
        </div>
        <Skeleton className="h-5 w-24" />
      </div>
      <div className="mx-auto flex w-full max-w-[720px] flex-col gap-6">
        <div className="flex flex-col gap-3 pt-10">
          <div className="h-7" />
          <div className="pbs-skel-line text-page-title max-[639px]:h-10">
            <Skeleton w="55%" />
          </div>
        </div>
        <EditorSkeleton />
      </div>
    </SkeletonGroup>
  );
}
