// 7.7 SN-10/11: /api/v1/threads/{id}/comments. Every method calls authenticateApiRequest first (src/server/api/services.ts has the rest).
import { authenticateApiRequest } from "@/server/api/auth";
import { methodNotAllowed, R, serve } from "@/server/api/services";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

export async function GET(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "POST", "/api/v1/threads/{id}/comments");
}

export async function POST(request: Request, ctx: Ctx) {
  return serve(request, await authenticateApiRequest(request), R.addComment, await ctx.params);
}

export async function PUT(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "POST", "/api/v1/threads/{id}/comments");
}

export async function PATCH(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "POST", "/api/v1/threads/{id}/comments");
}

export async function DELETE(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "POST", "/api/v1/threads/{id}/comments");
}
