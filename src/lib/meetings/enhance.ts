/*
 * 7.3 MT-3 enhanced notes. Claude answers with a plan (which of the person's blocks go where, plus new AI blocks);
 * the server builds the notes from it, copying the person's blocks unchanged, so their words never pass through
 * the model (spec Stop and enhanced notes, logic 7-9). Pure.
 */

/** A BlockNote block, plus our marks on AI blocks: ai (not yet kept) and segment_ids (for Jump to moment). */
export type NoteBlock = { id: string; type: string; props?: Record<string, unknown>; content?: unknown; children?: NoteBlock[]; ai?: boolean; segment_ids?: string[] };
export type PlanItem = { type: "user_block"; block_id: string } | { type: "ai_block"; kind: "paragraph" | "bullet" | "heading"; text: string; segment_ids?: string[] };
export type EnhancePlan = { sections: { title: string; items: PlanItem[] }[] };

export const MAX_AI_BLOCKS = 60;
export const MAX_AI_CHARS = 400;
export const EMPTY_NOTES_LINE = "Written from the transcript. Check it before you rely on it.";

/** Text of an inline content array or a block (with its children). */
export function inlineText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content.map((c) => (c && typeof c === "object" ? ("text" in c ? String((c as { text: unknown }).text ?? "") : inlineText((c as { content?: unknown }).content)) : "")).join("");
}
export function blockText(b: NoteBlock): string {
  const own = inlineText(b.content);
  const kids = (b.children ?? []).map(blockText).filter(Boolean);
  return [own, ...kids].filter(Boolean).join("\n");
}
export const blocksPlainText = (blocks: NoteBlock[]) => blocks.map(blockText).filter((t) => t.trim()).join("\n");

/** The person's notes for the prompt: one line per top-level block with its id. Empty blocks are left out. */
export const numberedNotes = (blocks: NoteBlock[]) =>
  blocks
    .filter((b) => blockText(b).trim())
    .map((b) => `[${b.id}] ${blockText(b).replace(/\s+/g, " ").trim()}`)
    .join("\n");

const aiBlock = (id: string, kind: "paragraph" | "bullet" | "heading", text: string, segment_ids: string[] = []): NoteBlock => ({
  id,
  type: kind === "bullet" ? "bulletListItem" : kind,
  props: kind === "heading" ? { level: 3 } : {},
  content: [{ type: "text", text: text.slice(0, MAX_AI_CHARS), styles: {} }],
  children: [],
  ai: true,
  segment_ids,
});

/** Problems with a plan: unknown or repeated user block ids. Missing ones are repaired, not errors. */
export function planErrors(plan: EnhancePlan, userBlocks: NoteBlock[]): string[] {
  const known = new Set(userBlocks.map((b) => b.id));
  const seen = new Set<string>();
  const errs: string[] = [];
  for (const s of plan.sections ?? [])
    for (const it of s.items ?? []) {
      if (it.type !== "user_block") continue;
      if (!known.has(it.block_id)) errs.push(`Unknown block id ${it.block_id}.`);
      else if (seen.has(it.block_id)) errs.push(`Block ${it.block_id} is placed twice.`);
      seen.add(it.block_id);
    }
  return errs;
}

/**
 * Builds enhanced notes from a plan. Each section gets an AI heading unless it opens with one of the person's own
 * headings. Every user block appears exactly once and unchanged; any the plan left out go at the end under
 * "Your other notes". AI blocks: at most 400 characters each, 60 in all, segment ids limited to real ones.
 */
export function planToContent(plan: EnhancePlan, userBlocks: NoteBlock[], validSegmentIds: Set<string>, newId: () => string): NoteBlock[] {
  const byId = new Map(userBlocks.map((b) => [b.id, b]));
  const placed = new Set<string>();
  const out: NoteBlock[] = [];
  let aiCount = 0;
  const addAi = (kind: "paragraph" | "bullet" | "heading", text: string, segs: string[] = []) => {
    if (aiCount >= MAX_AI_BLOCKS || !text.trim()) return;
    aiCount++;
    out.push(aiBlock(newId(), kind, text.trim(), segs.filter((s) => validSegmentIds.has(s))));
  };
  for (const section of plan.sections ?? []) {
    const items = (section.items ?? []).filter((it) => (it.type === "user_block" ? byId.has(it.block_id) && !placed.has(it.block_id) : it.text?.trim()));
    if (!items.length) continue; // an empty section isn't shown
    const first = items[0];
    const opensWithOwnHeading = first.type === "user_block" && byId.get(first.block_id)!.type === "heading";
    if (!opensWithOwnHeading && section.title?.trim()) addAi("heading", section.title);
    for (const it of items) {
      if (it.type === "user_block") {
        if (placed.has(it.block_id)) continue;
        placed.add(it.block_id);
        out.push(structuredClone(byId.get(it.block_id)!));
      } else addAi(it.kind, it.text, it.segment_ids);
    }
  }
  const left = userBlocks.filter((b) => !placed.has(b.id) && blockText(b).trim());
  if (left.length) {
    out.push(aiBlock(newId(), "heading", "Your other notes"));
    for (const b of left) out.push(structuredClone(b));
  }
  if (!userBlocks.some((b) => blockText(b).trim())) out.unshift(aiBlock(newId(), "paragraph", EMPTY_NOTES_LINE));
  return out;
}

/** The fallback when the model's plan stays invalid: the person's blocks in order, then every AI block under one heading. */
export function fallbackContent(plan: EnhancePlan, userBlocks: NoteBlock[], validSegmentIds: Set<string>, newId: () => string): NoteBlock[] {
  const ai = (plan.sections ?? []).flatMap((s) => (s.items ?? []).filter((i): i is Extract<PlanItem, { type: "ai_block" }> => i.type === "ai_block"));
  return planToContent({ sections: [{ title: "", items: userBlocks.map((b) => ({ type: "user_block", block_id: b.id })) }, { title: "Added from the transcript", items: ai }] }, userBlocks, validSegmentIds, newId);
}

/** "Keep": the AI mark goes, the block becomes the person's own. */
export const keepBlocks = (content: NoteBlock[], ids: string[] | "all") =>
  content.map((b): NoteBlock => (b.ai && (ids === "all" || ids.includes(b.id)) ? (({ ai: _a, ...rest }) => rest)(b) : b));
/** "Remove": AI blocks with these ids go (only AI blocks can be removed this way). */
export const removeBlocks = (content: NoteBlock[], ids: string[] | "all") => content.filter((b) => !(b.ai && (ids === "all" || ids.includes(b.id))));

/** Claude unreachable: the PRD keeps trying for 30 minutes (1 minute apart for the first 5, then every 5). null = give up. */
export const ENHANCE_RETRY_MS = 30 * 60_000;
export function enhanceRetryDelay(requestedAt: number, now: number): number | null {
  const left = requestedAt + ENHANCE_RETRY_MS - now;
  if (left <= 0) return null;
  return Math.min(left, now - requestedAt < 5 * 60_000 ? 60_000 : 300_000);
}
