import { redirect } from "next/navigation";

/** People lives in Settings ▸ Organisation ▸ People; profiles stay at /people/<id>. */
export default function PeoplePage() {
  redirect("/settings/organisation/people");
}
