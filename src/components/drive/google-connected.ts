"use client";
/*
 * 7.5: has this person connected Google at all? Drive entries (Move to Drive, Add from Drive, New Google file, the page folder, the
 * "where should this go" question) show only if so, so someone who never connected sees 7.1/7.2 exactly as before. One server call
 * per page load, shared by every cell, block and upload. No static Drive import: cells.tsx loads this, and must gain no import cycle.
 */
import { useEffect, useState } from "react";
import { useKeepAppText } from "./app-text";

let asked: Promise<boolean> | null = null;
export function googleConnected(): Promise<boolean> {
  asked ??= import("@/server/drive-upload-actions").then((m) => m.googleConnectionShown()).then((r) => r.ok && r.data, () => false);
  return asked;
}

/** false until the answer is in, so nothing flashes in for someone who never connected. */
export function useGoogleConnected(): boolean {
  useKeepAppText();
  const [on, setOn] = useState(false);
  useEffect(() => {
    let alive = true;
    void googleConnected().then((v) => alive && setOn(v));
    return () => void (alive = false);
  }, []);
  return on;
}
