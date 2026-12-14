"use client";

/*
 * /p/[id] renders one of three views. Imported statically from the server page, all three shipped on every
 * /p/ page: a plain page loaded the whole database UI, and a table loaded BlockNote (DashboardPageView ->
 * ComponentBlock -> @blocknote/react). Through next/dynamic here (still server-rendered) each page loads only
 * the view it shows. A Server Component can't split a Client Component itself, hence this file.
 */
import dynamic from "next/dynamic";

export const DatabaseView = dynamic(() => import("@/components/database/DatabaseView").then((m) => m.DatabaseView));
export const DashboardPageView = dynamic(() => import("@/components/dashboard/DashboardPageView").then((m) => m.DashboardPageView));
