"use client";

/*
 * The Reckon block: which table, and what a person corrected. The report is worked out on the server for whoever is looking and
 * is never saved in the page. On a table's own page the block sits in the description and its report shows under the grid.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useTranslations } from "next-intl";
import { useRouter } from "next/navigation";
import { useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { HostPageContext } from "@/components/editor/components/ComponentBlock";
import { useLoad, useTableStream } from "@/components/editor/components/data";
import { ClientShellContext } from "@/components/shell/ClientContext";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { IconChevronDown, IconGear, IconTrash } from "@/components/ui/icons";
import { selectClass } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { listComponentSources } from "@/server/component-actions";
import type { ReckonAnswer } from "./answer";
import { parseOverrides } from "./config";
import type { MappingOverrides } from "./contract";
import { reckonParts } from "./engine/client";
import { useShownOn } from "./presence";
import "./reckon.css";

/** Edits land in bursts: one new report at most this often. */
const REFRESH_MS = 2000;

function useReport(tableId: string, raw: string) {
  const [state, setState] = useState<{ key: string; answer?: ReckonAnswer; failed?: boolean; busy: boolean }>({ key: "", busy: false });
  const key = `${tableId} ${raw}`;
  const [tick, setTick] = useState(0);
  const timer = useRef<number>(undefined);
  useEffect(() => {
    if (!tableId) return;
    const stop = new AbortController();
    setState((s) => ({ ...s, busy: true }));
    fetch(`/api/databases/${tableId}/reckon`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(parseOverrides(raw)), signal: stop.signal })
      .then(async (r) => {
        if (!r.ok && r.status !== 404) throw new Error(String(r.status));
        setState({ key, answer: (await r.json()) as ReckonAnswer, busy: false });
      })
      .catch(() => stop.signal.aborted || setState((s) => ({ ...s, key, failed: true, busy: false })));
    return () => stop.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, tick]);
  useEffect(() => () => clearTimeout(timer.current), []);
  const again = useCallback(() => {
    clearTimeout(timer.current);
    timer.current = undefined;
    setTick((n) => n + 1);
  }, []);
  const later = useCallback(() => void (timer.current ??= window.setTimeout(again, REFRESH_MS)), [again]);
  // A correction keeps the last report on screen, dimmed, until the new one is there; another table starts empty.
  const same = state.key.split(" ")[0] === tableId;
  return { answer: same ? state.answer : undefined, failed: same && Boolean(state.failed), busy: state.busy || state.key !== key, again, later };
}

function TableSelect({ value, onPick }: { value: string; onPick: (id: string) => void }) {
  const t = useTranslations("reckon");
  const { data } = useLoad("sources", listComponentSources);
  return (
    <select aria-label={t("table")} className={selectClass} value={value} disabled={!data} onChange={(e) => e.target.value && onPick(e.target.value)}>
      {data?.tables.some((x) => x.id === value) ? null : <option value={value}>{data ? t("chooseTable") : t("loading")}</option>}
      {data?.tables.map((x) => (
        <option key={x.id} value={x.id}>{`${x.title} (${x.where})`}</option>
      ))}
    </select>
  );
}

function ReckonView({ blockId, tableId, raw, editable, onChange, onRemove }: { blockId: string; tableId: string; raw: string; editable: boolean; onChange: (props: { databaseId?: string; overrides?: string }) => void; onRemove: () => void }) {
  const t = useTranslations("reckon");
  const router = useRouter();
  const pageId = useContext(HostPageContext);
  const { answer, failed, busy, again, later } = useReport(tableId, raw);
  useTableStream(answer?.state === "ready" ? tableId : null, later);
  const [open, setOpen] = useState(true);
  const [settings, setSettings] = useState(false);
  const [slot, setSlot] = useState<HTMLElement | null>(null);
  const [el, setEl] = useState<HTMLElement | null>(null);
  const underTable = pageId === tableId;
  useEffect(() => setSlot(underTable ? document.querySelector<HTMLElement>(`[data-reckon-slot="${tableId}"]`) : null), [underTable, tableId]);
  useShownOn(pageId, answer?.state === "ready" ? el : null);
  if (!reckonParts || answer?.state === "hidden") return null;
  const { ReckonReport, ReckonColumns } = reckonParts;
  const ready = answer?.state === "ready" ? answer : null;
  const correct = (o: MappingOverrides) => onChange({ overrides: JSON.stringify(o) });

  let body: ReactNode;
  if (!tableId) body = editable ? <TableSelect value="" onPick={(id) => onChange({ databaseId: id })} /> : <p>{t("noTable")}</p>;
  else if (ready) body = <ReckonReport report={ready.report} onOpenRow={(id) => router.push(`/p/${id}`)} onCorrect={editable ? () => setSettings(true) : undefined} />;
  else if (failed)
    body = (
      <p className="flex items-center gap-2">
        {t("failed")}
        <Button size="sm" variant="secondary" onClick={again}>{t("retry")}</Button>
      </p>
    );
  else if (answer) body = <p>{t(answer.state === "too_big" ? "tooBig" : "unavailable")}</p>;
  else
    body = (
      <SkeletonGroup className="flex flex-col gap-3">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-24 w-full" />
        <Skeleton className="h-40 w-full" />
      </SkeletonGroup>
    );

  const report = (
    <section ref={setEl} data-reckon-report={blockId} aria-label={t("title")} aria-busy={busy} contentEditable={false} className="pbs-reckon my-2 w-full min-w-0 scroll-mt-20 rounded-md border border-line p-3 text-sm text-ink-2">
      <div className="flex min-h-8 items-center gap-1">
        <button type="button" aria-expanded={open} onClick={() => setOpen((o) => !o)} className="-ml-1 mr-auto inline-flex min-w-0 items-center gap-1 rounded-sm px-1 py-1 text-left font-semibold text-ink hover:bg-hover pointer-coarse:min-h-11">
          <IconChevronDown size={16} className={cx("shrink-0 transition-transform", !open && "-rotate-90")} />
          <span className="truncate">{ready && !underTable ? t("titleOf", { table: ready.title || t("untitled") }) : t("title")}</span>
        </button>
        {editable && tableId ? (
          <Popover open={settings} onOpenChange={setSettings} align="end" label={t("settings")} className="flex flex-col gap-3" trigger={<IconButton size="sm" label={t("settings")} icon={<IconGear size={15} />} />}>
            {/* A table's own page always reports on that table. */}
            {underTable ? null : <TableSelect value={tableId} onPick={(id) => onChange({ databaseId: id, overrides: "{}" })} />}
            {ready ? <div className="pbs-reckon"><ReckonColumns recognition={ready.report.recognition} columns={ready.columns} overrides={parseOverrides(raw)} onChange={correct} /></div> : null}
          </Popover>
        ) : null}
        {/* In a page the block's own handle deletes it; under a table there is no handle to reach. */}
        {editable && underTable ? <IconButton size="sm" label={t("remove")} icon={<IconTrash size={15} />} onClick={onRemove} /> : null}
      </div>
      {open ? <div className={cx("mt-2 transition-opacity", busy && ready && "opacity-60")}>{body}</div> : null}
    </section>
  );
  return slot ? createPortal(report, slot) : report;
}

export const reckonBlock = createReactBlockSpec(
  { type: "reckon", propSchema: { databaseId: { default: "" }, overrides: { default: "{}" } }, content: "none" },
  {
    meta: { selectable: false },
    render: function Render({ block, editor }) {
      // Guests: nothing at all, and nothing asked of the server.
      if (useContext(ClientShellContext)) return <span hidden />;
      return (
        <ReckonView
          blockId={block.id}
          tableId={block.props.databaseId}
          raw={block.props.overrides}
          editable={editor.isEditable}
          onChange={(props) => editor.updateBlock(block, { props })}
          onRemove={() => editor.removeBlocks([block.id])}
        />
      );
    },
    toExternalHTML: () => <p>Reckon report (open in PBS to view)</p>,
  },
);
