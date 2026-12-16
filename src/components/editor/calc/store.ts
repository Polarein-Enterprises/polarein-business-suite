"use client";

/*
 * The page's calculations as one live store per editor. Every Calculation and Graph block on the page reads it, so a
 * change in any block (typed here, or by a collaborator through Yjs) works everything out again for all of them.
 *
 * Blocks are read from editor.document on every editor change; slider drags go in `live` first (instant, local) and are
 * written to the block a moment later. Tables named by column() are loaded through loadTable(), the same permissioned
 * read page components use, so a viewer's calculation only ever sees columns that viewer can open.
 */
import type { BlockNoteEditor } from "@blocknote/core";
import { useSyncExternalStore } from "react";
import { fail, LIST_CAP, type Cx, type FValue } from "@/lib/formula/functions";
import { propValue } from "@/lib/formula";
import { parse } from "@/lib/formula/parser";
import { graphTableRefs, parseGraph } from "@/lib/calc/graph";
import { parseCalc, resolveTable, solveCalcs, tableRefs, type CalcBlock, type Solved, type TableSource } from "@/lib/calc";
import { listComponentSources } from "@/server/component-actions";
import { CHANGED_EVENT, fetchTable, type TableData } from "../components/data";

export type PageCalc = { blocks: CalcBlock[]; solved: Solved; tables: Cx["tables"]; /** Names of tables that are loading or can't be opened. */ tableState: Record<string, "loading" | "missing" | "ready"> };
type Ed = BlockNoteEditor<any, any, any>;
type Walk = { type: string; id: string; props: Record<string, unknown>; children?: Walk[] };

function walk(blocks: Walk[], f: (b: Walk) => void) {
  for (const b of blocks) {
    f(b);
    if (b.children?.length) walk(b.children, f);
  }
}
/** Calculation blocks on the page, in document order. */
export function calcBlocksOf(editor: Ed): CalcBlock[] {
  const out: CalcBlock[] = [];
  walk(editor.document as unknown as Walk[], (b) => b.type === "calc" && out.push({ id: b.id, cfg: parseCalc(String(b.props.config ?? "")) }));
  return out;
}
const refsOf = (text: string) => {
  try {
    return tableRefs(parse(text));
  } catch {
    return [];
  }
};

type Store = {
  snap: PageCalc;
  subs: Set<() => void>;
  live: Map<string, number | string | boolean>;
  sources: TableSource[] | null;
  data: Map<string, TableData>;
  pending: Set<string>;
  missing: Set<string>;
  off?: () => void;
  timer?: ReturnType<typeof setTimeout>;
  editor: Ed;
  /** Bumped when table data changes; with the blocks it decides whether anything needs working out again. */
  ver: number;
  key: string;
};
const stores = new WeakMap<Ed, Store>();
const key = (s: string) => s.trim().toLowerCase();

function reader(st: Store): Cx["tables"] {
  const table = (name: string): TableData => {
    const k = key(name);
    const d = st.data.get(k);
    if (d) return d;
    const hit = st.sources ? resolveTable(st.sources, name) : undefined;
    if (hit && "error" in hit) return fail(hit.error);
    if (st.missing.has(k) || (st.sources && !hit)) return fail(`There is no table called "${name}" that you can open.`);
    return fail(`Loading "${name}"…`);
  };
  return {
    column: (t, prop) => {
      const d = table(t);
      const p = d.props.find((x) => x.name === prop) ?? d.props.find((x) => key(x.name) === key(prop));
      if (!p) return fail(`"${st.sources?.find((x) => key(x.id) === key(t))?.title ?? t}" has no property called "${prop}".`);
      const people = new Map(d.people.map((x) => [x.id, { name: x.name }]));
      return d.rows.slice(0, LIST_CAP).map((r) => propValue(p as never, r as never, { row: r as never, props: d.props as never, people })) as FValue;
    },
    rows: (t) => table(t).rows.length,
  };
}

function recompute(st: Store) {
  const blocks = calcBlocksOf(st.editor).map((b) => {
    const v = st.live.get(b.id);
    return v === undefined ? b : { ...b, cfg: { ...b.cfg, value: v } };
  });
  const k = `${st.ver}|${JSON.stringify(blocks)}`;
  if (k === st.key) return; // nothing changed: keep the snapshot (a new one would re-render every block)
  st.key = k;
  const tables = reader(st);
  const solved = solveCalcs(blocks, tables);
  // Tables to load: every one a formula or a graph on the page names.
  const wanted = new Set<string>();
  for (const b of blocks) if (b.cfg.mode === "formula") refsOf(b.cfg.formula).forEach((t) => wanted.add(t));
  walk(st.editor.document as unknown as Walk[], (b) => b.type === "graph" && graphTableRefs(parseGraph(String(b.props.config ?? ""))).forEach((t) => wanted.add(t)));
  const tableState: PageCalc["tableState"] = {};
  for (const t of wanted) tableState[t] = st.data.has(key(t)) ? "ready" : st.missing.has(key(t)) ? "missing" : "loading";
  st.snap = { blocks, solved, tables, tableState };
  st.subs.forEach((f) => f());
  // Later, not now: the first recompute runs while a block renders, and a server action started there updates the router mid-render.
  setTimeout(() => void ensure(st, [...wanted]), 0);
}

async function ensure(st: Store, names: string[]) {
  const todo = names.filter((n) => !st.data.has(key(n)) && !st.missing.has(key(n)) && !st.pending.has(key(n)));
  if (!todo.length) return;
  todo.forEach((n) => st.pending.add(key(n)));
  try {
    if (!st.sources) {
      const r = await listComponentSources();
      st.sources = r.ok ? r.data.tables : [];
    }
    await Promise.all(
      todo.map(async (n) => {
        const hit = resolveTable(st.sources!, n);
        const r = hit && "table" in hit ? await fetchTable(hit.table.id) : null;
        if (r?.ok) st.data.set(key(n), r.data);
        else st.missing.add(key(n));
      }),
    );
  } finally {
    todo.forEach((n) => st.pending.delete(key(n)));
  }
  st.ver++;
  recompute(st);
}

/** Reload loaded tables (focus, or a write elsewhere on the page) without dropping what is shown meanwhile. */
async function refresh(st: Store) {
  if (!st.data.size) return;
  const names = [...st.data.keys()];
  await Promise.all(
    names.map(async (n) => {
      const hit = st.sources ? resolveTable(st.sources, n) : null;
      const r = hit && "table" in hit ? await fetchTable(hit.table.id) : null;
      if (r?.ok) st.data.set(n, r.data);
    }),
  );
  st.ver++;
  recompute(st);
}

function create(editor: Ed): Store {
  const st: Store = { snap: { blocks: [], solved: new Map(), tables: undefined, tableState: {} }, subs: new Set(), live: new Map(), sources: null, data: new Map(), pending: new Set(), missing: new Set(), editor, ver: 0, key: "" };
  recompute(st);
  return st;
}
function start(st: Store) {
  const kick = () => {
    clearTimeout(st.timer);
    st.timer = setTimeout(() => recompute(st), 0);
  };
  const off = st.editor.onChange(kick);
  const again = () => void refresh(st);
  window.addEventListener("focus", again);
  window.addEventListener(CHANGED_EVENT, again);
  recompute(st);
  st.off = () => {
    off?.();
    window.removeEventListener("focus", again);
    window.removeEventListener(CHANGED_EVENT, again);
    clearTimeout(st.timer);
  };
}

export function calcStore(editor: Ed): Store {
  let st = stores.get(editor);
  if (!st) stores.set(editor, (st = create(editor)));
  return st;
}
/** Shows a slider or field value on every block at once, before it is written to the block. null drops it. */
export function setLive(editor: Ed, id: string, v: number | string | boolean | null) {
  const st = calcStore(editor);
  if (v === null) st.live.delete(id);
  else st.live.set(id, v);
  recompute(st);
}

export function usePageCalc(editor: Ed): PageCalc {
  const st = calcStore(editor);
  return useSyncExternalStore(
    (cb) => {
      st.subs.add(cb);
      if (st.subs.size === 1) start(st);
      return () => {
        st.subs.delete(cb);
        if (!st.subs.size) st.off?.();
      };
    },
    () => st.snap,
    () => st.snap,
  );
}
