// 7.7 SN-11: /api/v1/openapi.json, behind the same gate as every other route.
import { authenticateApiRequest } from "@/server/api/auth";
import { openApiDocument } from "@/server/api/openapi";
import { methodNotAllowed, serve } from "@/server/api/services";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return serve(request, await authenticateApiRequest(request), { op: "openapi", pattern: "/api/v1/openapi.json", run: async () => ({ body: openApiDocument() }) });
}

export async function POST(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET", "/api/v1/openapi.json");
}

export async function PUT(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET", "/api/v1/openapi.json");
}

export async function PATCH(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET", "/api/v1/openapi.json");
}

export async function DELETE(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET", "/api/v1/openapi.json");
}
