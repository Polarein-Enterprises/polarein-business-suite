"use server";

/*
 * 7.9 AU-11 Settings ▸ Connectors ▸ WhatsApp Business: owners and admins only, the firm's own Meta app. The keys are sealed;
 * the address and the verify token are shown once, to paste into the app's webhook settings.
 */
import { z } from "zod";
import { translator } from "@/i18n/translator";
import { canManageOrg } from "@/lib/org";
import { createConnection } from "./connectors/connections";
import { connectorAddress, hashAddress, newAddressToken, outbound } from "./connectors/inbound";
import { requireClientColumns, requireFree } from "./connectors/setup";
import { GRAPH, type WhatsappConfig } from "./connectors/whatsapp";
import { OutboundError, pinnedRequest } from "./net/pinned-request";
import { AppError } from "./pages";
import { getCurrentUser } from "./session";

const say = translator(undefined, "connectors");

async function requireSetupAdmin() {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", say("error.adminsOnly"));
  return me;
}

const secret = z.string().trim().min(8).max(1000).regex(/^[\x21-\x7e]+$/);
const input = z.strictObject({ phoneNumberId: z.string().trim().regex(/^\d{5,30}$/), accessToken: secret, appSecret: secret, tableId: z.uuid(), phonePropId: z.uuid(), optInPropId: z.uuid() });

export async function connectWhatsapp(value: z.input<typeof input>): Promise<{ id: string; url: string; verifyToken: string }> {
  const me = await requireSetupAdmin();
  const parsed = input.safeParse(value);
  if (!parsed.success) throw new AppError("VALIDATION", say("error.invalid"));
  const v = parsed.data;
  await requireClientColumns(me, v.tableId, v.phonePropId, v.optInPropId);
  await requireFree(me.workspaceId, "whatsapp");
  // The token must be able to read this number before anything is saved: the number id alone claims nothing.
  let status: number;
  try {
    status = (await pinnedRequest(`${GRAPH}/${v.phoneNumberId}`, { headers: { authorization: `Bearer ${v.accessToken}` } }, outbound)).status;
  } catch (e) {
    if (e instanceof OutboundError) throw new AppError("VALIDATION", say("error.providerDown", { name: "WhatsApp" }));
    throw e;
  }
  if (status !== 200) throw new AppError("VALIDATION", say("error.keysRefused", { name: "WhatsApp" }));
  const token = newAddressToken();
  const verifyToken = newAddressToken();
  const config: WhatsappConfig = { tableId: v.tableId, phonePropId: v.phonePropId, optInPropId: v.optInPropId };
  let id: string;
  try {
    ({ id } = await createConnection({
      workspaceId: me.workspaceId, key: "whatsapp", name: "WhatsApp Business", createdBy: me.id, externalId: v.phoneNumberId, tokenHash: hashAddress(token),
      // The access token is not kept: nothing reads it after the check above.
      secrets: { appSecret: v.appSecret, verifyToken }, reach: { tables: [v.tableId] }, config,
    }));
  } catch (e) {
    // connections_external: another organisation has this number. (The driver's error is on `cause`.)
    if (((e as { cause?: { code?: string } }).cause?.code ?? (e as { code?: string }).code) === "23505") throw new AppError("CONFLICT", say("error.numberTaken"));
    throw e;
  }
  return { id, url: connectorAddress("whatsapp", token), verifyToken };
}
