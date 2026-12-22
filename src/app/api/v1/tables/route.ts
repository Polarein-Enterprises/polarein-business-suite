// 7.7 SN-10/11: /api/v1/tables. Every method calls authenticateApiRequest first (src/server/api/services.ts has the rest).
import { authenticateApiRequest } from "@/server/api/auth";
import { methodNotAllowed, R, serve } from "@/server/api/services";

export const dynamic = "force-dynamic";

export async function GET(request: Request) {
  return serve(request, await authenticateApiRequest(request), R.listTables);
}

export async function POST(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET", "/api/v1/tables");
}

export async function PUT(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET", "/api/v1/tables");
}

export async function PATCH(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET", "/api/v1/tables");
}

export async function DELETE(request: Request) {
  return methodNotAllowed(request, await authenticateApiRequest(request), "GET", "/api/v1/tables");
}
