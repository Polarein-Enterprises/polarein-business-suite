/* 7.9 AU-9 incoming webhooks. No "server-only" import. */

/**
 * The whole of POST /api/connectors/webhook/[token]: rate limit, the endpoint by the token's hash, signature over the raw body,
 * replay, then writeRow on the mapped table and triggerWorkflowsForWebhook. An unknown address and a bad signature answer the
 * same 401.
 */
export async function receiveWebhook(token: string, request: Request): Promise<Response> {
  void [token, request];
  throw new Error("not built");
}
