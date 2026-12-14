import { Skeleton, SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

/* Inbox (InboxList): the h1, the unread line, then rows of dot, sentence, time and a Mark read button (py-3 around h-7). */
export default function Loading() {
  return (
    <SkeletonGroup className="flex max-w-2xl flex-col gap-6">
      <SkeletonText lines={1} widths={["5rem"]} className="text-title" />
      <div className="flex flex-col gap-2">
        <div className="flex h-7 items-center">
          <SkeletonText lines={1} widths={["4.5rem"]} className="text-sm" />
        </div>
        <div className="flex flex-col border-t border-line">
          {[64, 52, 70, 48, 58, 44].map((w) => (
            <div key={w} className="flex items-center gap-3 border-b border-line py-3">
              <Skeleton className="size-1.5 shrink-0 rounded-full" />
              <Skeleton className="h-3" w={`${w}%`} />
              <Skeleton className="ml-auto h-2.5 w-14 shrink-0" />
              <Skeleton className="h-7 w-20 shrink-0" />
            </div>
          ))}
        </div>
      </div>
    </SkeletonGroup>
  );
}
