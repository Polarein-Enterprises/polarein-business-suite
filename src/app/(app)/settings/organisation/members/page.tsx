import { redirect } from "next/navigation";

/** Old URL: Members is a tab of People now. */
export default function OrgMembersPage() {
  redirect("/settings/organisation/people?tab=members");
}
