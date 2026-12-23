"use client";

/*
 * 7.9 AU-13: one workflow. Its steps (canvas or list), Save, Publish, "Test with a row", and its runs. Edits stay in the
 * browser until Save; leaving with unsaved ones asks first. The draft never touches runs: only Publish does.
 */
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { useEffect, useState, useSyncExternalStore, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { Input } from "@/components/ui/Input";
import { Segmented } from "@/components/ui/Segmented";
import { IconChevronLeft } from "@/components/ui/icons";
import type { DraftGraph, GraphProblem, NodeType } from "@/lib/automations/types";
import { uuid } from "@/lib/uuid";
import { deleteWorkflow, getWorkflow, publishWorkflow, saveWorkflow, setWorkflowStatus } from "@/server/workflow-actions";
import { AddDialog } from "./AddDialog";
import { insertStep, joinable, joinStep, layout, nextOf, removedWith, removeStep, unlink, type Slot, type Step } from "./graph";
import type { Options } from "./options";
import { Runs } from "./Runs";
import { StepDialog } from "./StepDialog";
import { StepCanvas, StepList } from "./Steps";
import { summaryOf, type Words } from "./summary";
import { TestDialog } from "./TestDialog";

export type Workflow = Extract<Awaited<ReturnType<typeof getWorkflow>>, { ok: true }>["data"];

const NARROW = "(max-width: 767px)";
const useNarrow = () =>
  useSyncExternalStore(
    (on) => {
      const m = window.matchMedia(NARROW);
      m.addEventListener("change", on);
      return () => m.removeEventListener("change", on);
    },
    () => window.matchMedia(NARROW).matches,
    () => true,
  );

/** A step's place is where the canvas draws it: the server stores it with the step. */
const placed = (g: DraftGraph): DraftGraph => {
  const { at } = layout(g);
  return { ...g, nodes: g.nodes.map((n) => ({ ...n, position: at.get(n.id) ?? n.position })) };
};
const newStep = (type: NodeType): Step => ({ id: uuid(), type, position: { x: 0, y: 0 }, config: {} });
const START: DraftGraph = { nodes: [{ id: "trigger", type: "trigger", position: { x: 0, y: 0 }, config: {} }], edges: [] };
const draftOf = (w: Workflow): DraftGraph => (w.draft.nodes?.length ? w.draft : START);

export function WorkflowEditor({ first, options }: { first: Workflow; options: Options }) {
  const t = useTranslations("workflows");
  const rules = useTranslations("databaseViews");
  const router = useRouter();
  const narrow = useNarrow();
  const [workflow, setWorkflow] = useState(first);
  const [name, setName] = useState(first.name);
  const [graph, setGraph] = useState(() => draftOf(first));
  const [saved, setSaved] = useState(() => JSON.stringify([first.name, draftOf(first)]));
  const [problems, setProblems] = useState<GraphProblem[]>([]);
  const [error, setError] = useState<string>();
  const [note, setNote] = useState<string>();
  const [tab, setTab] = useState<"steps" | "runs">(first.published ? "runs" : "steps");
  const [view, setView] = useState<"canvas" | "list">("canvas");
  const [editing, setEditing] = useState<string>();
  const [adding, setAdding] = useState<Slot>();
  const [testing, setTesting] = useState(false);
  const [pending, start] = useTransition();
  const dirty = JSON.stringify([name, graph]) !== saved;

  // Leaving with unsaved changes: the browser asks on reload and close, and a click on any link inside the app asks here.
  useEffect(() => {
    if (!dirty) return;
    const unload = (e: BeforeUnloadEvent) => e.preventDefault();
    const click = (e: MouseEvent) => {
      const a = (e.target as Element).closest?.("a[href]");
      if (a && !confirm(t("editor.leave"))) {
        e.preventDefault();
        e.stopPropagation();
      }
    };
    window.addEventListener("beforeunload", unload);
    document.addEventListener("click", click, true);
    return () => {
      window.removeEventListener("beforeunload", unload);
      document.removeEventListener("click", click, true);
    };
  }, [dirty, t]);

  const change = (g: DraftGraph) => {
    setGraph(g);
    setNote(undefined);
    setError(undefined);
    setProblems([]);
  };
  const reload = async () => {
    const r = await getWorkflow(workflow.id);
    if (r.ok) setWorkflow(r.data);
  };
  /** Saves the draft; false when the server refused. */
  const save = async () => {
    setError(undefined);
    const g = placed(graph);
    const r = await saveWorkflow(workflow.id, { name, graph: g });
    if (!r.ok) {
      setError(r.error);
      return false;
    }
    // The server stamps conditions with their columns' types: read back what it kept.
    const got = await getWorkflow(workflow.id);
    const kept = got.ok ? got.data : { ...workflow, name, draft: g };
    setWorkflow(kept);
    setName(kept.name);
    setGraph(draftOf(kept));
    setSaved(JSON.stringify([kept.name, draftOf(kept)]));
    return true;
  };
  const act = (fn: () => Promise<void>) => start(fn);
  const onSave = () => act(async () => void ((await save()) && setNote(t("editor.saved"))));
  const onPublish = () =>
    act(async () => {
      if (!(await save())) return;
      const r = await publishWorkflow(workflow.id);
      if (!r.ok) {
        setError(r.error);
        setProblems(r.problems ?? []);
        setTab("steps");
        return;
      }
      setProblems([]);
      setNote(t("editor.published"));
      await reload();
    });
  const onStatus = () =>
    act(async () => {
      const r = await setWorkflowStatus(workflow.id, workflow.status === "active" ? "paused" : "active");
      setError(r.ok ? undefined : r.error);
      await reload();
    });
  const onDelete = () => {
    if (!confirm(t("editor.confirmDelete", { name: workflow.name }))) return;
    act(async () => {
      const r = await deleteWorkflow(workflow.id);
      if (!r.ok) return setError(r.error);
      setSaved(JSON.stringify([name, graph]));
      router.push("/settings/organisation/workflows");
      router.refresh();
    });
  };

  // Something not yet published, or a stopped workflow that publishing again would put right.
  const publishable = !workflow.published || dirty || workflow.changed || Boolean(workflow.stopped);
  const trigger = graph.nodes.find((n) => n.type === "trigger");
  const tableId = trigger?.config.kind === "schedule" ? undefined : (trigger?.config.tableId as string | undefined);
  const stepName = (id: string) => {
    const n = graph.nodes.find((x) => x.id === id);
    return n ? t(`type.${n.type}`) : "";
  };
  const editingStep = graph.nodes.find((n) => n.id === editing);
  const steps = {
    graph,
    problems,
    summary: (s: Step) => summaryOf(t as unknown as Words, s, options, rules as unknown as Words),
    onOpen: setEditing,
    onAdd: setAdding,
    onUnlink: (slot: Slot) => change(unlink(graph, slot)),
  };
  const general = problems.filter((p) => !p.nodeId);

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex flex-wrap items-center gap-2">
        <Button asChild variant="ghost" size="sm" className="max-sm:h-11">
          <Link href="/settings/organisation/workflows">
            <IconChevronLeft size={14} />
            {t("editor.back")}
          </Link>
        </Button>
        <span className="rounded-sm bg-hover px-1.5 py-0.5 text-xs font-medium text-ink-2">{t(`status.${workflow.status}`)}</span>
        <span aria-live="polite" className="text-sm text-ink-3">{dirty ? t("editor.unsaved") : workflow.published && workflow.changed ? t("editor.unpublished") : note}</span>
      </div>
      <Input aria-label={t("editor.name")} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      <div className="grid grid-cols-2 items-center gap-2 sm:flex sm:flex-wrap">
        <Button variant="primary" className="max-sm:h-11" disabled={pending || !publishable} onClick={onPublish}>{t("editor.publish")}</Button>
        <Button className="max-sm:h-11" disabled={pending || !dirty} onClick={onSave}>{t("editor.save")}</Button>
        <Button className="max-sm:h-11" disabled={pending} onClick={() => act(async () => void ((!dirty || (await save())) && setTesting(true)))}>{t("editor.test")}</Button>
        {workflow.published ? (
          <Button className="max-sm:h-11" disabled={pending} onClick={onStatus}>{workflow.status === "active" ? t("editor.pause") : t("editor.resume")}</Button>
        ) : null}
        <Button variant="ghost" className="ml-auto max-sm:hidden" disabled={pending} onClick={onDelete}>{t("editor.delete")}</Button>
      </div>
      {workflow.stopped ? <p className="rounded-md bg-danger-soft px-3 py-2 text-sm break-words text-danger-ink">{t("editor.stopped", { reason: workflow.stopped })}</p> : null}
      {error ? <p role="alert" className="text-sm break-words text-danger-ink">{error}</p> : null}
      {general.length && !error ? <p role="alert" className="text-sm text-danger-ink">{general.map((p) => p.message).join(" ")}</p> : null}

      <div className="flex flex-wrap items-center justify-between gap-2">
        <Segmented className="max-sm:[&_[role=radio]]:min-h-11" label={t("editor.views")} value={tab} onChange={setTab} options={[{ value: "steps", label: t("editor.steps") }, { value: "runs", label: t("editor.runs") }]} />
        {tab === "steps" && !narrow ? (
          <Segmented size="sm" label={t("editor.layout")} value={view} onChange={setView} options={[{ value: "canvas", label: t("editor.canvas") }, { value: "list", label: t("editor.listLayout") }]} />
        ) : null}
      </div>

      <div className={cx(tab !== "steps" && "hidden")}>{narrow || view === "list" ? <StepList {...steps} /> : tab === "steps" ? <StepCanvas {...steps} /> : null}</div>
      {tab === "runs" ? <Runs workflowId={workflow.id} /> : null}
      {/* On a phone it is the last thing on the page, away from the buttons used every day. */}
      <Button variant="ghost" className="mt-4 h-11 self-start sm:hidden" disabled={pending} onClick={onDelete}>{t("editor.delete")}</Button>

      {adding ? (
        <AddDialog
          join={nextOf(graph, adding) ? [] : joinable(graph, adding).map((n) => ({ id: n.id, name: stepName(n.id) }))}
          onClose={() => setAdding(undefined)}
          onAdd={(type) => {
            const step = newStep(type);
            change(insertStep(graph, adding, step));
            setAdding(undefined);
            setEditing(step.id);
          }}
          onJoin={(id) => {
            change(joinStep(graph, adding, id));
            setAdding(undefined);
          }}
        />
      ) : null}
      {editingStep ? (
        <StepDialog
          key={editingStep.id}
          step={editingStep}
          triggerTableId={tableId}
          options={options}
          removes={removedWith(graph, editingStep.id)}
          onClose={() => setEditing(undefined)}
          onApply={(config) => {
            change({ ...graph, nodes: graph.nodes.map((n) => (n.id === editingStep.id ? { ...n, config } : n)) });
            setEditing(undefined);
          }}
          {...(editingStep.type === "trigger" ? {} : { onRemove: () => (change(removeStep(graph, editingStep.id)), setEditing(undefined)) })}
        />
      ) : null}
      {testing ? <TestDialog workflowId={workflow.id} tableId={tableId} stepName={stepName} onClose={() => setTesting(false)} /> : null}
    </div>
  );
}
