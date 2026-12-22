import { Suspense } from "react";
import { SearchPage } from "@/components/search/SearchPage";

export const metadata = { title: "Search" };

export default function Page() {
  return (
    <Suspense>
      <SearchPage />
    </Suspense>
  );
}
