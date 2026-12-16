import { buildId } from "@/server/build-id";

/** The running build's id, for open tabs to notice a new deploy (src/lib/version-skew.ts). Public; never cached. */
export const dynamic = "force-dynamic";
export const GET = () => Response.json({ id: buildId() }, { headers: { "Cache-Control": "no-store" } });
