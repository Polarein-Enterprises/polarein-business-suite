"use server";

/*
 * 7.9 AU-10 Settings ▸ Connectors ▸ Exotel, Knowlarity: owners and admins only. The keys are sealed; the address is shown once,
 * in the answer that made it. Changing the table or the keys is disconnect, then connect.
 */
import { z } from "zod";
import { translator } from "@/i18n/translator";
import { canManageOrg } from "@/lib/org";
import { createConnection } from "./connectors/connections";
import { requireClientColumns, requireFree } from "./connectors/setup";
import { connectorAddress, hashAddress, newAddressToken, outbound } from "./connectors/inbound";
import { basic, exotelApi, type PhoneConfig } from "./connectors/phone";
import { OutboundError, pinnedRequest } from "./net/pinned-request";
import { AppError } from "./pages";
import { getCurrentUser } from "./session";

const say = translator(undefined, "connectors");

async function requireSetupAdmin() {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", say("error.adminsOnly"));
  return me;
}

const key = z.string().trim().min(1).max(200).regex(/^[\x21-\x7e]+$/);
const common = {
  tableId: z.uuid(),
  phonePropId: z.uuid(),
  /** The provider plays the recorded-line announcement: nothing switches on until the admin says it is set up. */
  announcementConfirmed: z.literal(true),
};
const exotel = z.strictObject({ ...common, accountSid: z.string().trim().regex(/^[A-Za-z0-9_-]{2,64}$/), region: z.enum(["singapore", "mumbai"]), apiKey: key, apiToken: key });
const knowlarity = z.strictObject({ ...common, apiKey: key, authKey: key });

const parse = <T extends z.ZodType>(s: T, v: unknown): z.output<T> => {
  const r = s.safeParse(v);
  if (!r.success) throw new AppError("VALIDATION", say("error.invalid"));
  return r.data;
};

async function connect(provider: "exotel" | "knowlarity", me: { id: string; workspaceId: string }, config: PhoneConfig, secrets: Record<string, string>) {
  const token = newAddressToken();
  const row = await createConnection({
    workspaceId: me.workspaceId, key: provider, name: provider === "exotel" ? "Exotel" : "Knowlarity", createdBy: me.id, secrets,
    tokenHash: hashAddress(token), reach: { tables: [config.tableId] }, config,
  });
  return { id: row.id, url: connectorAddress("phone", token) };
}

export async function connectExotel(input: z.input<typeof exotel>): Promise<{ id: string; url: string }> {
  const me = await requireSetupAdmin();
  const v = parse(exotel, input);
  await requireClientColumns(me, v.tableId, v.phonePropId);
  await requireFree(me.workspaceId, "exotel");
  const config: PhoneConfig = { tableId: v.tableId, phonePropId: v.phonePropId, accountSid: v.accountSid, region: v.region };
  // The keys are tried once before they are saved.
  let status: number;
  try {
    status = (await pinnedRequest(exotelApi(config, "Calls.json?PageSize=1"), { headers: { authorization: basic(v.apiKey, v.apiToken) } }, outbound)).status;
  } catch (e) {
    if (e instanceof OutboundError) throw new AppError("VALIDATION", say("error.providerDown", { name: "Exotel" }));
    throw e;
  }
  if (status !== 200) throw new AppError("VALIDATION", say("error.keysRefused", { name: "Exotel" }));
  return connect("exotel", me, config, { apiKey: v.apiKey, apiToken: v.apiToken });
}

export async function connectKnowlarity(input: z.input<typeof knowlarity>): Promise<{ id: string; url: string }> {
  const me = await requireSetupAdmin();
  const v = parse(knowlarity, input);
  await requireClientColumns(me, v.tableId, v.phonePropId);
  await requireFree(me.workspaceId, "knowlarity");
  return connect("knowlarity", me, { tableId: v.tableId, phonePropId: v.phonePropId }, { apiKey: v.apiKey, authKey: v.authKey });
}
