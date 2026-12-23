"use client";

/* GW-9 "Show previews as pictures": a choice this viewer keeps in their browser. Every preview on screen follows it. */
import { useSyncExternalStore } from "react";

const KEY = "pbs.drive.previewsAsPictures";
const EVENT = "pbs:drive-pictures";
const subscribe = (on: () => void) => {
  window.addEventListener(EVENT, on);
  window.addEventListener("storage", on); // another tab
  return () => (window.removeEventListener(EVENT, on), window.removeEventListener("storage", on));
};
const read = () => {
  try {
    return localStorage.getItem(KEY) === "1";
  } catch {
    return false; // storage blocked: previews stay live
  }
};

export const usePreviewPictures = () => useSyncExternalStore(subscribe, read, () => false);

export function setPreviewPictures(on: boolean) {
  try {
    if (on) localStorage.setItem(KEY, "1");
    else localStorage.removeItem(KEY);
  } catch {
    return;
  }
  window.dispatchEvent(new Event(EVENT));
}
