/* POST /api/connectors/github/webhook (7.9 AU-8): the GitHub App's one webhook address. Everything is in receiveGithub. */
import { receiveGithub } from "@/server/connectors/github";

export async function POST(request: Request) {
  // gate: public (signed by GitHub with the app's webhook secret, checked over the raw body before anything is read from it)
  return receiveGithub(request);
}
