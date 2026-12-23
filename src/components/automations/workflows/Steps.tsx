"use client";

/*
 * 7.9 AU-13: the steps under the trigger, as a canvas or as a list. Both do the same things with the same buttons: open a
 * step, add one where the "+" is, and remove a link between two ways that meet. The list needs no mouse and fits a phone.
 */
import { Background, Handle, Position, ReactFlow, type Edge, type Node, type NodeProps } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { useTranslations } from "next-intl";
import type { ReactNode } from "react";
import { cx } from "@/components/ui/cx";
import { IconClose, IconPlus } from "@/components/ui/icons";
import { IconButton } from "@/components/ui/Button";
import type { DraftGraph, GraphProblem } from "@/lib/automations/types";
import { layout, treeOf, WIDTH, type Slot, type Step, type Tree } from "./graph";

export type StepsProps = {
  graph: DraftGraph;
  problems: GraphProblem[];
  summary: (s: Step) => string;
  onOpen: (id: string) => void;
  onAdd: (slot: Slot) => void;
  onUnlink: (slot: Slot) => void;
};

/** What a slot's "+" is called: the step it follows and, when there are two ways, which one. */
function useNames(graph: DraftGraph) {
  const t = useTranslations("workflows");
  const byId = new Map(graph.nodes.map((n) => [n.id, n]));
  const name = (id: string) => {
    const at = graph.nodes.findIndex((n) => n.id === id);
    const same = graph.nodes.filter((n) => n.type === byId.get(id)!.type);
    return same.length > 1 ? `${t(`type.${byId.get(id)!.type}`)} ${same.findIndex((n) => n.id === graph.nodes[at]!.id) + 1}` : t(`type.${byId.get(id)!.type}`);
  };
  return {
    t,
    byId,
    name,
    addLabel: (slot: Slot) => t("editor.addAfter", { after: slot.branch ? `${name(slot.from)}, ${t(`branch.${slot.branch}`)}` : name(slot.from) }),
  };
}

function StepCard({ step, title, summary, problems, onOpen, fixed }: { step: Step; title: string; summary: string; problems: string[]; onOpen: () => void; fixed?: boolean }) {
  return (
    <button
      type="button"
      data-step={step.id}
      onClick={onOpen}
      className={cx(
        "nodrag nopan flex min-w-0 flex-col gap-0.5 rounded-md border bg-surface-raised px-3 py-2 text-left shadow-xs transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)",
        problems.length ? "border-danger" : "border-line-strong",
        fixed ? "h-[72px] w-[220px] overflow-hidden" : "w-full max-w-md min-h-11",
      )}
    >
      <span className="text-sm font-semibold text-ink">{title}</span>
      {problems.length ? <span className={cx("text-xs text-danger-ink", fixed && "line-clamp-2")}>{problems.join(" ")}</span> : summary ? <span className={cx("text-xs break-words text-ink-3", fixed && "line-clamp-2")}>{summary}</span> : null}
    </button>
  );
}

const Plus = ({ label, onClick }: { label: string; onClick: () => void }) => (
  <IconButton variant="secondary" size="sm" className="nodrag nopan pointer-coarse:size-11" label={label} data-add="" icon={<IconPlus size={14} />} onClick={onClick} />
);

/* ----------------------------------------------------------------- list */

export function StepList({ graph, problems, summary, onOpen, onAdd, onUnlink }: StepsProps) {
  const { t, byId, name, addLabel } = useNames(graph);
  const { root, loose } = treeOf(graph);
  const card = (id: string) => (
    <StepCard step={byId.get(id)!} title={name(id)} summary={summary(byId.get(id)!)} problems={problems.filter((p) => p.nodeId === id).map((p) => p.message)} onOpen={() => onOpen(id)} />
  );
  const render = (tree: Tree): ReactNode => {
    const two = tree.lines.length > 1;
    return (
      <li key={tree.id} className="flex min-w-0 flex-col gap-2">
        {card(tree.id)}
        {tree.lines.map((line) => (
          <div key={line.slot!.branch ?? "then"} className={cx("flex min-w-0 flex-col gap-2", two && "ml-2 border-l border-line-strong pl-3")}>
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              {two ? <span className="text-xs font-medium text-ink-3">{t(`branch.${line.slot!.branch}`)}</span> : null}
              <Plus label={addLabel(line.slot!)} onClick={() => onAdd(line.slot!)} />
              {line.joins ? (
                <>
                  <span className="text-sm text-ink-2">{t("editor.goesTo", { step: name(line.to!) })}</span>
                  <IconButton size="sm" className="pointer-coarse:size-11" label={t("editor.unlink")} icon={<IconClose size={14} />} onClick={() => onUnlink(line.slot!)} />
                </>
              ) : !line.child ? (
                <span className="text-xs text-ink-4">{t("editor.end")}</span>
              ) : null}
            </div>
            {line.child ? <ol className="flex min-w-0 flex-col gap-2">{render(line.child)}</ol> : null}
          </div>
        ))}
      </li>
    );
  };
  return (
    <div className="flex min-w-0 flex-col gap-4">
      <ol aria-label={t("editor.steps")} className="flex min-w-0 flex-col gap-2">{root ? render(root) : null}</ol>
      {loose.length ? (
        <section className="flex flex-col gap-2">
          <h3 className="text-xs font-medium text-ink-3">{t("editor.loose")}</h3>
          {loose.map((id) => (
            <div key={id}>{card(id)}</div>
          ))}
        </section>
      ) : null}
    </div>
  );
}

/* --------------------------------------------------------------- canvas */

type CardData = { card: ReactNode };
type PlusData = { button: ReactNode };
const hidden = "!pointer-events-none !opacity-0";
const CardNode = ({ data }: NodeProps<Node<CardData>>) => (
  <>
    <Handle type="target" position={Position.Top} className={hidden} />
    {data.card}
    <Handle type="source" position={Position.Bottom} className={hidden} />
  </>
);
const PlusNode = ({ data }: NodeProps<Node<PlusData>>) => (
  <div className="flex w-[220px] justify-center">
    <Handle type="target" position={Position.Top} className={hidden} />
    {data.button}
    <Handle type="source" position={Position.Bottom} className={hidden} />
  </div>
);
const NODE_TYPES = { card: CardNode, plus: PlusNode };
/** Nothing is selected or dragged on this canvas, so the library would switch the pointer off on its nodes: their buttons need it. */
const CLICKABLE = { pointerEvents: "all" as const };

export function StepCanvas({ graph, problems, summary, onOpen, onAdd }: StepsProps) {
  const { t, byId, name, addLabel } = useNames(graph);
  const { at, adds } = layout(graph);
  const line = { stroke: "var(--line-strong)", strokeWidth: 1.5 };
  const nodes: Node[] = graph.nodes.flatMap((step) => {
    const position = at.get(step.id);
    if (!position) return [];
    const card = <StepCard fixed step={step} title={name(step.id)} summary={summary(step)} problems={problems.filter((p) => p.nodeId === step.id).map((p) => p.message)} onOpen={() => onOpen(step.id)} />;
    return [{ id: step.id, type: "card", position, data: { card }, width: 220, height: 72, style: CLICKABLE }];
  });
  const edges: Edge[] = [];
  for (const add of adds) {
    const key = `+${add.slot.from}:${add.slot.branch ?? ""}`;
    nodes.push({ id: key, type: "plus", position: { x: add.x, y: add.y }, data: { button: <Plus label={addLabel(add.slot)} onClick={() => onAdd(add.slot)} /> }, width: 220, height: 28, style: CLICKABLE });
    edges.push({ id: `a${key}`, source: add.slot.from, target: key, style: line, type: "smoothstep", ...(add.slot.branch ? { label: t(`branch.${add.slot.branch}`) } : {}) });
    if (add.to && byId.has(add.to)) edges.push({ id: `b${key}`, source: key, target: add.to, style: line, type: "smoothstep" });
  }
  // Wide enough to show one column at full size; the person drags to see the rest.
  const columns = Math.max(1, ...[...at.values()].map((p) => p.x / WIDTH + 1));
  const rows = Math.max(...[...at.values()].map((p) => p.y), 0);
  return (
    <div
      className="min-w-0 overflow-hidden rounded-md border border-line bg-surface-sunken [--xy-edge-label-background-color:var(--surface-sunken)] [--xy-edge-label-color:var(--ink-2)] [--xy-background-color:transparent]"
      style={{ height: Math.min(640, Math.max(360, rows + 200)) }}
    >
      <ReactFlow
        // A step added or removed frames the whole graph again.
        key={`${graph.nodes.length}:${columns}`}
        nodes={nodes}
        edges={edges}
        nodeTypes={NODE_TYPES}
        fitView
        fitViewOptions={{ maxZoom: 1, padding: 0.12 }}
        minZoom={0.4}
        maxZoom={1.25}
        nodesDraggable={false}
        nodesConnectable={false}
        nodesFocusable={false}
        edgesFocusable={false}
        elementsSelectable={false}
        zoomOnScroll={false}
        zoomOnDoubleClick={false}
        preventScrolling={false}
        aria-label={t("editor.canvas")}
      >
        <Background gap={20} color="var(--line)" />
      </ReactFlow>
    </div>
  );
}
