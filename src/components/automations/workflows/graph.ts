/* 7.9 AU-13: the builder's moves on a draft graph. Pure. A graph is shown as steps under the trigger; two ways can meet again. */
import { NODE_BRANCHES, type Branch, type DraftGraph, type NodeType } from "@/lib/automations/types";

export type Step = DraftGraph["nodes"][number];
export type Slot = { from: string; branch?: Branch };

export const branchesOf = (type: NodeType): (Branch | undefined)[] => [...(NODE_BRANCHES[type] ?? [undefined])];
const edgeAt = (g: DraftGraph, s: Slot) => g.edges.find((e) => e.from === s.from && e.branch === s.branch);
export const nextOf = (g: DraftGraph, s: Slot) => edgeAt(g, s)?.to;
const without = (g: DraftGraph, s: Slot) => g.edges.filter((e) => !(e.from === s.from && e.branch === s.branch));
const link = (s: Slot, to: string) => ({ from: s.from, to, ...(s.branch ? { branch: s.branch } : {}) });

/** Puts a new step in a slot; what was there follows it (on its first branch). */
export function insertStep(g: DraftGraph, slot: Slot, step: Step): DraftGraph {
  const after = nextOf(g, slot);
  const edges = [...without(g, slot), link(slot, step.id), ...(after ? [link({ from: step.id, branch: branchesOf(step.type)[0] }, after)] : [])];
  return { nodes: [...g.nodes, step], edges };
}

/** Every step reachable from `start`, itself included. */
function below(g: DraftGraph, start: string): Set<string> {
  const seen = new Set<string>();
  const walk = (id: string) => {
    if (seen.has(id)) return;
    seen.add(id);
    for (const e of g.edges) if (e.from === id) walk(e.to);
  };
  walk(start);
  return seen;
}

/** Steps an empty slot may lead into instead of a new one: anything that doesn't go round in a circle. */
export const joinable = (g: DraftGraph, slot: Slot) => g.nodes.filter((n) => n.type !== "trigger" && !below(g, n.id).has(slot.from));
export const joinStep = (g: DraftGraph, slot: Slot, to: string): DraftGraph => ({ nodes: g.nodes, edges: [...without(g, slot), link(slot, to)] });
export const unlink = (g: DraftGraph, slot: Slot): DraftGraph => ({ nodes: g.nodes, edges: without(g, slot) });

/** How many steps removing this one takes with it besides itself (only a step with two ways has any). */
export function removedWith(g: DraftGraph, id: string): number {
  return g.nodes.length - removeStep(g, id).nodes.length - 1;
}

/** Takes a step out. With one way on, what follows moves up; with two, the steps only it led to go too. */
export function removeStep(g: DraftGraph, id: string): DraftGraph {
  const out = g.edges.filter((e) => e.from === id);
  if (out.length <= 1) {
    const to = out[0]?.to;
    const edges = g.edges.flatMap((e) => (e.from === id ? [] : e.to !== id ? [e] : to ? [{ ...e, to }] : []));
    return { nodes: g.nodes.filter((n) => n.id !== id), edges };
  }
  const trigger = g.nodes.find((n) => n.type === "trigger")?.id ?? "";
  const cut: DraftGraph = { nodes: g.nodes.filter((n) => n.id !== id), edges: g.edges.filter((e) => e.from !== id && e.to !== id) };
  const before = below(g, trigger);
  const after = below(cut, trigger);
  const nodes = cut.nodes.filter((n) => after.has(n.id) || !before.has(n.id));
  const kept = new Set(nodes.map((n) => n.id));
  return { nodes, edges: cut.edges.filter((e) => kept.has(e.from) && kept.has(e.to)) };
}

export type Branchline = {
  slot?: Slot;
  /** The step the slot leads into; none: nothing follows. */
  to?: string;
  /** Already shown above: this way joins it. */
  joins?: boolean;
  child?: Tree;
};
export type Tree = { id: string; lines: Branchline[] };

/** The steps as a tree from the trigger, each shown once; then whatever is connected to nothing. */
export function treeOf(g: DraftGraph): { root: Tree | null; loose: string[] } {
  const seen = new Set<string>();
  const nodes = new Map(g.nodes.map((n) => [n.id, n]));
  const build = (id: string): Tree => {
    seen.add(id);
    return {
      id,
      lines: branchesOf(nodes.get(id)!.type).map((branch) => {
        const slot = { from: id, ...(branch ? { branch } : {}) };
        const to = nextOf(g, slot);
        if (!to || !nodes.has(to)) return { slot };
        return seen.has(to) ? { slot, to, joins: true } : { slot, to, child: build(to) };
      }),
    };
  };
  const trigger = g.nodes.find((n) => n.type === "trigger");
  const root = trigger ? build(trigger.id) : null;
  return { root, loose: g.nodes.filter((n) => !seen.has(n.id)).map((n) => n.id) };
}

export const WIDTH = 240;
export const ROW = 150;

/** Where the canvas draws each step and each "+": leaves side by side, a parent centred over its ways. */
export function layout(g: DraftGraph) {
  const at = new Map<string, { x: number; y: number }>();
  const adds: { slot: Slot; x: number; y: number; to?: string; joins?: boolean }[] = [];
  let column = 0;
  const place = (t: Tree, depth: number): number => {
    const xs = t.lines.map((line) => {
      if (line.child) {
        const x = place(line.child, depth + 1);
        adds.push({ slot: line.slot!, x, y: depth * ROW + 100, to: line.to });
        return x;
      }
      const x = column++ * WIDTH;
      adds.push({ slot: line.slot!, x, y: depth * ROW + 100, to: line.to, joins: line.joins });
      return x;
    });
    const x = xs.length ? (xs[0]! + xs[xs.length - 1]!) / 2 : column++ * WIDTH;
    at.set(t.id, { x, y: depth * ROW });
    return x;
  };
  const { root, loose } = treeOf(g);
  if (root) place(root, 0);
  for (const id of loose) at.set(id, { x: column++ * WIDTH, y: 0 });
  return { at, adds };
}
