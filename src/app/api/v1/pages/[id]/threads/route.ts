// 7.7 SN-10/11: /api/v1/pages/{id}/threads. Every method calls authenticateApiRequest first (src/server/api/services.ts has the rest).
import { authenticateApiRequest } from "@/server/api/auth";
import { methodNotAllowed, R, serve } from "@/server/api/services";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  return serve(request, await authenticateApiRequest(request), R.listThreads, await ctx.params);
}

export async function POST(request: Request, ctx: Ctx) {
  return serve(request, await authenticateApiRequest(request), R.createThread, await ctx.params);
}

export async function PUT(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET, POST", "/api/v1/pages/{id}/threads");
}

export async function PATCH(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET, POST", "/api/v1/pages/{id}/threads");
}

export async function DELETE(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET, POST", "/api/v1/pages/{id}/threads");
}
