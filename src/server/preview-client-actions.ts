"use server";
/* 7.6 AC-13: the Share dialog's "View as client" picker. Read only; the gate is previewTargets (Full access or owner/admin). */
import { previewTargets } from "./preview-as-client";
import { getCurrentUser } from "./session";

export async function listPreviewTargets(pageId: string) {
  return previewTargets(await getCurrentUser(), pageId);
}
