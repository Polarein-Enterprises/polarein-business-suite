"use client";

import dynamic from "next/dynamic";

/* The calendar view and FullCalendar load only when a calendar view is shown. */
export const CalendarView = dynamic(() => import("./CalendarViewImpl"), { ssr: false, loading: () => <div className="mt-1 h-96 animate-pulse rounded-md bg-hover" /> });
