import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getTranslations } from "next-intl/server";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import type { ReactNode } from "react";
import { areaMessages } from "@/i18n/request";
import { validateAuthorizeParams } from "@/lib/mcp/oauth-params";
import { redirectMatches } from "@/lib/mcp/redirect";
import { beginConsent, getClient, mcpResource, oauthOrigin } from "@/server/mcp/oauth";
import { getSignedInUser, getWorkspace } from "@/server/session";
import { Consent, Notice } from "./Consent";

export async function generateMetadata(): Promise<Metadata> {
  const t = await getTranslations("public.connect");
  return { title: t("pageTitle"), robots: { index: false } };
}
export const dynamic = "force-dynamic";

type Props = { searchParams: Promise<Record<string, string | string[] | undefined>> };

/** Outside the app shell: the card's client components get this page's text and no more. */
export default async function AuthorizePage(props: Props) {
  const card: ReactNode = await authorizeCard(props);
  return <NextIntlClientProvider messages={await areaMessages("public")}>{card}</NextIntlClientProvider>;
}

async function authorizeCard({ searchParams }: Props) {
  const sp = await searchParams;
  const origin = oauthOrigin((await headers()).get("host"));
  if (!origin) return <Notice kind="bad" />;
  // Never redirect until the client and the exact redirect_uri are known to match what was registered.
  const rawClient = typeof sp.client_id === "string" ? sp.client_id : "", rawRedirect = typeof sp.redirect_uri === "string" ? sp.redirect_uri : "";
  const client = await getClient(rawClient);
  if (!client || !redirectMatches(client.redirectUris, rawRedirect)) return <Notice kind="bad" />;
  const v = validateAuthorizeParams(sp, mcpResource(origin));
  if (!v.ok) {
    const u = new URL(rawRedirect);
    u.searchParams.set("error", v.error);
    u.searchParams.set("iss", origin);
    if (typeof sp.state === "string" && sp.state.length <= 512 && !/[\x00-\x1f\x7f]/.test(sp.state)) u.searchParams.set("state", sp.state);
    redirect(u.toString());
  }
  const user = await getSignedInUser();
  if (!user) {
    // After sign-in, /login sends the person back to this exact request.
    const q = new URLSearchParams();
    for (const [k, val] of Object.entries(sp)) if (typeof val === "string") q.set(k, val);
    return <Notice kind="signin" next={`/oauth/authorize?${q}`} />;
  }
  const p = v.value;
  const c = await beginConsent(user, { clientId: p.clientId, redirectUri: p.redirectUri, codeChallenge: p.codeChallenge, state: p.state, resource: p.resource });
  if (!c.ok) return <Notice kind={c.reason} />;
  const ws = await getWorkspace(user.workspaceId);
  return <Consent consentId={c.consentId} clientName={c.clientName} redirectHost={c.redirectHost} orgName={ws?.name ?? ""} personName={user.name} allowWrite={c.allowWrite} />;
}
