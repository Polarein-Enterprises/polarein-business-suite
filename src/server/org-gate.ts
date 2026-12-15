import "server-only";
import { notFound } from "next/navigation";
import { canSeeOrgSection, type OrgSection } from "@/lib/settings-nav";
import { getCurrentUser } from "./session";

/** Settings ▸ Organisation pages: the current user, or 404 when their role doesn't see this page (spec §2.1). */
export async function orgPageUser(slug: OrgSection) {
  const user = await getCurrentUser();
  if (!canSeeOrgSection(user.role, slug)) notFound();
  return user;
}
