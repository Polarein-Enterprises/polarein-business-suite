import { ApiScreen } from "@/components/settings/api/ApiScreen";
import { listApiTokens } from "@/server/api-token-actions";
import { getPlatformSettings } from "@/server/platform-settings";
import { orgPageUser } from "@/server/org-gate";

export const metadata = { title: "API and connections" };

/** Organisation ▸ API: owners and admins only; everyone else gets the standard not-found page. */
export default async function OrgApiPage() {
  const user = await orgPageUser("api");
  const [tokens, s] = await Promise.all([listApiTokens(), getPlatformSettings(user.workspaceId)]);
  const jsonTokens = JSON.parse(JSON.stringify(tokens));
  return <ApiScreen key={user.workspaceId} initial={jsonTokens} apiEnabled={s.apiEnabled} expiryDays={s.defaultTokenExpiryDays} />;
}
