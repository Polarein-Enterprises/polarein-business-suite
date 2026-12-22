import "server-only";
import { notFound } from "next/navigation";
import { canSeeOrgSection, type OrgSection } from "@/lib/settings-nav";
import { hasCapability } from "./capabilities";
import { getCurrentUser } from "./session";

/** Settings ▸ Organisation pages: the current user, or 404 when their role doesn't see this page (spec §2.1). */
export async function orgPageUser(slug: OrgSection) {
  const user = await getCurrentUser();
  if (canSeeOrgSection(user.role, slug)) return user;
  // 7.6 AC-20: a Member whose custom role views the audit log opens that one page.
  if (slug === "audit" && (await hasCapability(user, "view_audit"))) return user;
  notFound();
}
