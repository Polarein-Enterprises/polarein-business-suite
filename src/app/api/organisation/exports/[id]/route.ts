/*
 * POST /api/organisation/exports/[id] (7.8 GP-4): the full workspace export, once, to the owner who asked for it. The form field
 * `token` comes from createExportDownload. POST so the token stays out of addresses and logs; no other method, no cache.
 */
import { Readable } from "node:stream";
import { z } from "zod";
import { cappedForm } from "@/lib/capped-body";
import { assertSameOrigin } from "@/server/assert-origin";
import { db } from "@/server/db";
import { takeDownload } from "@/server/general/export";
import { getSignedInUser } from "@/server/session";

const no = (status: number, error: string) => Response.json({ error }, { status, headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" } });

export async function POST(request: Request, ctx: { params: Promise<{ id: string }> }) {
  const refused = assertSameOrigin(request);
  if (refused) return refused;
  const user = await getSignedInUser();
  if (!user || user.role !== "owner") return no(403, "Only organisation owners can download an export.");
  const { id } = await ctx.params;
  const token = await cappedForm(request, 4096).then((f) => f.get("token"), () => null);
  if (!z.uuid().safeParse(id).success || typeof token !== "string") return no(404, "This download doesn't exist.");
  const found = await takeDownload(db.$client, user, id, token);
  if (!found) return no(404, "This download doesn't exist, has expired or was already used.");
  return new Response(Readable.toWeb(found.stream) as ReadableStream<Uint8Array>, {
    headers: {
      "content-type": "application/gzip",
      "content-disposition": `attachment; filename="pbs-export-${new Date().toISOString().slice(0, 10)}.tar.gz"`,
      "content-length": String(found.size),
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    },
  });
}
