/*
 * POST /api/forms/[token]/submit: form submission endpoint (PRD 7.2 TB-11). Public forms need no sign-in; members
 * forms need a signed-in person with view access. All rules live in src/server/form-submit.ts.
 */
import { submitForm } from "@/server/form-submit";
import { getSignedInUser } from "@/server/session";

export async function POST(req: Request, { params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  return submitForm(req, token, await getSignedInUser(), {});
}
