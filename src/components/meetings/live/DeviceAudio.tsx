"use client";
/* 7.9 C8: tells the safety copy who is signed in, and clears what should no longer be on this device. */
import { useEffect } from "react";
import { setPieceOwner, sweepPieces } from "./safety-store";

export function DeviceAudio({ userId }: { userId: string }) {
  setPieceOwner(userId); // during render: before any child reads the store
  useEffect(() => void sweepPieces(), [userId]);
  return null;
}
