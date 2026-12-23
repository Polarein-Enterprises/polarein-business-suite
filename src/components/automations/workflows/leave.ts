"use client";

/*
 * Leaving a screen with unsaved changes asks first: reload and close (the browser asks), a click on a link, the Back
 * button, and the command palette (lib/leave-guard).
 */
import { useEffect, useRef } from "react";
import { setLeaveGuard } from "@/lib/leave-guard";

export function useLeaveGuard(dirty: boolean, question: string) {
  const unsaved = useRef(dirty);
  const pushed = useRef(false);
  useEffect(() => {
    unsaved.current = dirty;
  }, [dirty]);

  // Back can't be refused, so one extra history entry for this same screen is kept in front of it.
  useEffect(() => {
    if (dirty && !pushed.current) {
      window.history.pushState(window.history.state, "", window.location.href);
      pushed.current = true;
    }
  }, [dirty]);
  useEffect(() => {
    const here = window.location.pathname;
    const back = () => {
      if (!pushed.current || window.location.pathname !== here) return;
      if (unsaved.current && !window.confirm(question)) return window.history.pushState(window.history.state, "", window.location.href);
      pushed.current = false;
      window.history.back();
    };
    window.addEventListener("popstate", back);
    return () => window.removeEventListener("popstate", back);
  }, [question]);

  useEffect(() => {
    if (!dirty) return;
    const ask = () => window.confirm(question);
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    const click = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.("a[href]");
      if (a && !ask()) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    const release = setLeaveGuard(ask);
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    return () => {
      release();
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty, question]);
}
