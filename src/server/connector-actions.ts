"use server";

/* 7.9 AU-5 the Connectors page: owners and admins only, their own organisation only. Nothing here returns a secret. */
import { translator } from "@/i18n/translator";
import { and, desc, eq, ne } from "drizzle-orm";
import { canManageOrg } from "@/lib/org";
import { ConnectorError, disconnect } from "./connectors/connections";
import { CONNECTOR_KEYS, CONNECTORS, type ConnectorKey } from "./connectors/registry";
import { listSlackChannels } from "./connectors/slack";
import { db, schema } from "./db";
import { AppError } from "./pages";
import { getCurrentUser } from "./session";

const say = translator(undefined, "connectors");

const { connections: c, connectorEvents: ev } = schema;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

async function requireConnectorAdmin() {
  const me = await getCurrentUser();
  if (!canManageOrg(me.role)) throw new AppError("FORBIDDEN", say("error.adminsOnly"));
  return me;
}
async function requireConnection(workspaceId: string, id: string) {
  const [row] = UUID.test(id) ? await db.select({ id: c.id }).from(c).where(and(eq(c.id, id), eq(c.workspaceId, workspaceId))) : [];
  if (!row) throw new AppError("NOT_FOUND", say("error.notFound"));
  return row;
}

export type ConnectorView = {
  key: ConnectorKey;
  name: string;
  purpose: string;
  configured: boolean;
  reachKind: "channels" | "tables";
  connections: { id: string; name: string; status: "active" | "needs_attention" | "disconnected"; scopes: string[]; reach: Record<string, unknown>; lastOkAt: Date | null; lastError: string | null; lastErrorAt: Date | null }[];
};

/** Every connector there is, with this organisation's connections that are not disconnected. */
export async function listConnectors(): Promise<ConnectorView[]> {
  const me = await requireConnectorAdmin();
  const rows = await db
    .select({ id: c.id, key: c.connectorKey, name: c.name, status: c.status, scopes: c.scopes, reach: c.reach, lastOkAt: c.lastOkAt, lastError: c.lastError, lastErrorAt: c.lastErrorAt })
    .from(c)
    .where(and(eq(c.workspaceId, me.workspaceId), ne(c.status, "disconnected")))
    .orderBy(desc(c.createdAt));
  return CONNECTOR_KEYS.map((key) => {
    const info = CONNECTORS[key];
    return { key, name: info.name, purpose: say(info.purposeKey), configured: info.configured(), reachKind: info.reachKind, connections: rows.filter((r) => r.key === key).map(({ key: _, ...r }) => r) };
  });
}

/** A connection's last 50 calls. */
export async function connectorLog(connectionId: string) {
  const me = await requireConnectorAdmin();
  await requireConnection(me.workspaceId, connectionId);
  return db
    .select({ id: ev.id, at: ev.at, direction: ev.direction, status: ev.status, summary: ev.summary })
    .from(ev)
    .where(and(eq(ev.connectionId, connectionId), eq(ev.workspaceId, me.workspaceId)))
    .orderBy(desc(ev.at))
    .limit(50);
}

export async function disconnectConnector(connectionId: string): Promise<void> {
  const me = await requireConnectorAdmin();
  try {
    await disconnect({ id: me.id, workspaceId: me.workspaceId }, connectionId);
  } catch (e) {
    if (e instanceof ConnectorError) throw new AppError("NOT_FOUND", e.message);
    throw e;
  }
}

/** The Slack workspace's public channels, for the admin's screens. */
export async function connectorSlackChannels(): Promise<{ id: string; name: string }[]> {
  const me = await requireConnectorAdmin();
  return listSlackChannels(me.workspaceId);
}
