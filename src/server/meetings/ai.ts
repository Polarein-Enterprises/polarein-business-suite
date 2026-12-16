/*
 * 7.3 Claude Messages API client (fetch, no SDK). The key comes from src/server/integrations.ts (saved key, else ANTHROPIC_API_KEY), server-side only; requests and
 * answers are never logged. Errors become ClaudeError with a plain message and whether a retry may help.
 */
import { getCredential, messagesUrl } from "../integrations";

/** Is there an Anthropic key (saved in Settings ▸ Keys & connections, else ANTHROPIC_API_KEY)? */
export const aiConfigured = async (workspaceId: string) => Boolean(await getCredential(workspaceId, "anthropic"));

export class ClaudeError extends Error {
  constructor(
    message: string,
    public retryable: boolean,
  ) {
    super(message);
  }
}

export type ClaudeUsage = { input_tokens?: number; output_tokens?: number; cache_read_input_tokens?: number; cache_creation_input_tokens?: number };

/** Sends a request whose message names `tool` (tool_choice auto) and returns that tool's input. */
export async function callTool(workspaceId: string, { tool, ...body }: { tool: string } & Record<string, unknown>, fetchImpl: typeof fetch = fetch): Promise<{ input: unknown; usage: ClaudeUsage }> {
  const key = (await getCredential(workspaceId, "anthropic"))?.values.apiKey;
  if (!key) throw new ClaudeError("Summaries need an AI key. An Admin can add it in Settings ▸ Keys & connections.", false);
  let res: Response;
  try {
    res = await fetchImpl(messagesUrl(), {
      method: "POST",
      headers: { "content-type": "application/json", "x-api-key": key, "anthropic-version": "2023-06-01" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(600_000),
    });
  } catch {
    throw new ClaudeError("The AI service couldn't be reached. We'll keep trying.", true);
  }
  const streamed = res.ok && (res.headers.get("content-type") ?? "").includes("text/event-stream");
  const json = (streamed ? await readStream(res).catch(() => ({})) : await res.json().catch(() => ({}))) as { content?: { type: string; name?: string; input?: unknown }[]; usage?: ClaudeUsage; error?: { type?: string; message?: string } };
  if (!res.ok) {
    const msg = json.error?.message ?? "";
    console.error(`[meetings] Claude ${res.status} ${json.error?.type ?? ""}: ${msg.slice(0, 300)}`); // the API's error text only, never the request
    if (res.status === 401 || res.status === 403) throw new ClaudeError("The AI key was refused. An Admin should check the key in Settings ▸ Keys & connections.", false);
    if (/credit|billing/i.test(msg)) throw new ClaudeError("The AI service is not available right now. An Admin should check the Claude account.", false);
    if (res.status === 404 || (res.status === 400 && /model/i.test(msg))) throw new ClaudeError("The AI model in Settings ▸ Meetings isn't available. An Admin should pick another.", false);
    throw new ClaudeError("The AI service is busy or failed. We'll try again.", res.status === 429 || res.status >= 500);
  }
  const block = json.content?.find((c) => c.type === "tool_use" && c.name === tool);
  if (!block) throw new ClaudeError("The AI answer was incomplete. We'll try again.", true);
  return { input: block.input, usage: json.usage ?? {} };
}

/** Reads a streamed Messages answer into the shape of a plain one: tool_use blocks with their input assembled from the JSON deltas. */
async function readStream(res: Response) {
  const blocks: { type: string; name?: string; json: string }[] = [];
  const usage: ClaudeUsage = {};
  let error: { type?: string; message?: string } | undefined;
  const text = await res.text();
  for (const chunk of text.split("\n\n")) {
    const data = chunk.split("\n").find((l) => l.startsWith("data:"))?.slice(5).trim();
    if (!data) continue;
    const e = JSON.parse(data) as { type: string; index?: number; content_block?: { type: string; name?: string }; delta?: { type?: string; partial_json?: string }; usage?: ClaudeUsage; message?: { usage?: ClaudeUsage }; error?: { type?: string; message?: string } };
    if (e.type === "message_start") Object.assign(usage, e.message?.usage);
    else if (e.type === "message_delta") Object.assign(usage, e.usage);
    else if (e.type === "content_block_start") blocks[e.index ?? blocks.length] = { type: e.content_block?.type ?? "", name: e.content_block?.name, json: "" };
    else if (e.type === "content_block_delta" && e.delta?.type === "input_json_delta") blocks[e.index ?? 0].json += e.delta.partial_json ?? "";
    else if (e.type === "error") error = e.error;
  }
  if (error) throw new Error(error.message);
  return { content: blocks.filter(Boolean).map((b) => ({ type: b.type, name: b.name, input: b.type === "tool_use" ? JSON.parse(b.json || "{}") : undefined })), usage };
}
