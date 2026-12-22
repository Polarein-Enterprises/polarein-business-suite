// 7.7 SN-10/11: /api/v1/pages/{id}/blocks. Every method calls authenticateApiRequest first (src/server/api/services.ts has the rest).
import { authenticateApiRequest } from "@/server/api/auth";
import { methodNotAllowed, R, serve } from "@/server/api/services";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "POST, PUT", "/api/v1/pages/{id}/blocks");
}

export async function POST(request: Request, ctx: Ctx) {
  return serve(request, await authenticateApiRequest(request), R.saveBlocks, await ctx.params);
}

export async function PUT(request: Request, ctx: Ctx) {
  return serve(request, await authenticateApiRequest(request), R.replaceBlocks, await ctx.params);
}

export async function PATCH(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "POST, PUT", "/api/v1/pages/{id}/blocks");
}

export async function DELETE(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "POST, PUT", "/api/v1/pages/{id}/blocks");
}
