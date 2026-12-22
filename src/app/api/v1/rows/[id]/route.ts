// 7.7 SN-10/11: /api/v1/rows/{id}. Every method calls authenticateApiRequest first (src/server/api/services.ts has the rest).
import { authenticateApiRequest } from "@/server/api/auth";
import { methodNotAllowed, R, serve } from "@/server/api/services";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request, ctx: Ctx) {
  return serve(request, await authenticateApiRequest(request), R.getRow, await ctx.params);
}

export async function POST(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET, PATCH", "/api/v1/rows/{id}");
}

export async function PUT(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET, PATCH", "/api/v1/rows/{id}");
}

export async function PATCH(request: Request, ctx: Ctx) {
  return serve(request, await authenticateApiRequest(request), R.updateRow, await ctx.params);
}

export async function DELETE(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET, PATCH", "/api/v1/rows/{id}");
}
