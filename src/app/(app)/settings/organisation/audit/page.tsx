import { OrgAudit } from "@/components/settings/org/OrgAudit";
import { orgPageUser } from "@/server/org-gate";
import { auditFilters, listAudit } from "@/server/security-actions";

export const metadata = { title: "Audit log" };

/** Organisation ▸ Audit log: owners and admins, read-only. */
export default async function OrgAuditPage() {
  const user = await orgPageUser("audit");
  const [first, filters] = await Promise.all([listAudit(), auditFilters()]);
  return <OrgAudit key={user.workspaceId} first={first} filters={filters} />;
}
