import { notFound } from "next/navigation";
import { ApiScreen } from "@/components/settings/api/ApiScreen";
import { canManageOrg } from "@/lib/org";
import { listApiTokens } from "@/server/api/tokens-actions";
import { getPlatformSettings } from "@/server/platform-settings";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "API and connections" };

/** Organisation ▸ API: owners and admins only; everyone else gets the standard not-found page. */
export default async function OrgApiPage() {
  const user = await getCurrentUser();
  if (!canManageOrg(user.role)) notFound();
  const [tokens, s] = await Promise.all([listApiTokens(), getPlatformSettings(user.workspaceId)]);
  const jsonTokens = JSON.parse(JSON.stringify(tokens));
  return <ApiScreen key={user.workspaceId} initial={jsonTokens} apiEnabled={s.apiEnabled} expiryDays={s.defaultTokenExpiryDays} />;
}
