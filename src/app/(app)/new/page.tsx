import { Suspense } from "react";
import { NewItem } from "@/components/workspace/NewItem";

export const metadata = { title: "New" };

/* The sidebar's "+": nothing is fetched here, so the chooser shows at once; nothing exists until a kind is picked. */
export default function NewPage() {
  return (
    <Suspense>
      <NewItem />
    </Suspense>
  );
}
