import { redirect } from "next/navigation";

/** Old URL: Teams is a tab of People now. */
export default function OrgTeamsPage() {
  redirect("/settings/organisation/people?tab=teams");
}
