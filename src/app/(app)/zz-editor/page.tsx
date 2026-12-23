"use client";
// TEMPORARY (pass C check). Never commit.
import dynamic from "next/dynamic";
const Inner = dynamic(() => import("./inner"), { ssr: false });
export default function Page() {
  return <Inner />;
}
