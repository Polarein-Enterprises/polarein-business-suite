"use client";

/*
 * 7.6 AC-10, AC-7, AC-23: what a client sees of a shared table view: read only, the fields and rows the scope allows, with row
 * peek, CSV export and approve / send back when the scope turns them on. Everything is fetched through the scoped server actions.
 */
import { useTranslations } from "next-intl";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Textarea } from "@/components/ui/Input";
import { decideRow, exportView, getClientView, peekRow } from "@/server/client-view-actions";
import type { readClientView } from "@/server/client-views";

type View = Awaited<ReturnType<typeof readClientView>>;
type Field = View["fields"][number];
type Row = View["rows"][number];

function show(f: Field, v: unknown, yes: string, no: string): string {
  if (v === null || v === undefined || v === "") return "";
  const name = (id: unknown) => f.options.find((o) => o.id === id)?.name ?? "";
  if (f.type === "approval") return name((v as { state: string }).state);
  if (f.type === "select" || f.type === "status") return name(v);
  if (f.type === "multi_select") return Array.isArray(v) ? v.map(name).join(", ") : "";
  if (f.type === "checkbox") return v === true ? yes : no;
  if (typeof v === "object") return "";
  return String(v);
}

export function ClientView({ id, initial }: { id: string; initial: View }) {
  const [view, setView] = useState(initial);
  const [rows, setRows] = useState<Row[]>(initial.rows);
  const [peek, setPeek] = useState<Row | null>(null);
  const [note, setNote] = useState("");
  const [comment, setComment] = useState("");
  const [pending, start] = useTransition();
  const t = useTranslations("database.clientView");

  const refresh = () => start(async () => {
    const r = await getClientView(id, 0);
    if (r.ok) (setView(r.data), setRows(r.data.rows));
  });
  const more = () => start(async () => {
    const r = await getClientView(id, rows.length);
    if (r.ok) setRows((x) => [...x, ...r.data.rows]);
  });
  const open = (row: Row) =>
    view.can.peek
      ? start(async () => {
          const r = await peekRow(id, row.id);
          r.ok ? setPeek(r.data) : setNote(r.error);
        })
      : undefined;
  const download = () =>
    start(async () => {
      const r = await exportView(id);
      if (!r.ok) return setNote(r.error);
      const a = Object.assign(document.createElement("a"), { href: URL.createObjectURL(new Blob([r.data], { type: "text/csv;charset=utf-8" })), download: `${view.name || "view"}.csv` });
      a.click();
      URL.revokeObjectURL(a.href);
    });
  const decide = (row: Row, d: "approve" | "send_back") =>
    start(async () => {
      const r = await decideRow(id, row.id, d, comment);
      if (!r.ok) return setNote(r.error);
      setPeek(null);
      setComment("");
      refresh();
    });
  const ap = view.can.approveProp;

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-4 py-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h1 className="text-2xl font-semibold text-ink">{view.table}{view.name ? ` · ${view.name}` : ""}</h1>
        {view.can.export ? <Button onClick={download} disabled={pending}>{t("exportCsv")}</Button> : null}
      </div>
      {note ? <p role="alert" className="text-sm text-danger-ink">{note}</p> : null}
      {view.total === 0 ? (
        <p className="py-10 text-center text-ink-3">{t("nothing")}</p>
      ) : (
        <div className="overflow-x-auto rounded-md border border-line">
          <table className="w-full min-w-max border-collapse text-sm">
            <thead>
              <tr className="border-b border-line bg-hover text-left text-ink-2">
                {view.fields.map((f) => <th key={f.id} className="px-3 py-2 font-medium">{f.name}</th>)}
                {ap ? <th className="px-3 py-2" /> : null}
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.id} className="border-b border-line last:border-0" onClick={() => open(row)} style={{ cursor: view.can.peek ? "pointer" : undefined }}>
                  {view.fields.map((f) => <td key={f.id} className="max-w-72 truncate px-3 py-2.5 text-ink">{show(f, row.cells[f.id], t("yes"), t("no"))}</td>)}
                  {ap ? (
                    <td className="px-3 py-1 text-right" onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" disabled={pending} onClick={() => decide(row, "approve")}>{t("approve")}</Button>
                    </td>
                  ) : null}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <div className="flex items-center justify-between text-sm text-ink-3">
        <span>{t("rows", { count: view.total })}</span>
        {rows.length < view.total ? <Button onClick={more} disabled={pending}>{t("loadMore")}</Button> : null}
      </div>
      <Dialog open={Boolean(peek)} onOpenChange={(o) => !o && setPeek(null)} title={t("details")}>
        {peek ? (
          <div className="flex flex-col gap-3">
            <dl className="flex flex-col gap-2">
              {view.fields.map((f) => (
                <div key={f.id} className="flex flex-col">
                  <dt className="text-sm text-ink-3">{f.name}</dt>
                  <dd className="text-ink">{show(f, peek.cells[f.id], t("yes"), t("no")) || "–"}</dd>
                </div>
              ))}
            </dl>
            {ap ? (
              <>
                <Textarea aria-label={t("comment")} maxLength={1000} value={comment} onChange={(e) => setComment(e.target.value)} />
                <div className="flex justify-end gap-2">
                  <Button disabled={pending} onClick={() => decide(peek, "send_back")}>{t("sendBack")}</Button>
                  <Button variant="primary" disabled={pending} onClick={() => decide(peek, "approve")}>{t("approve")}</Button>
                </div>
              </>
            ) : null}
          </div>
        ) : null}
      </Dialog>
    </div>
  );
}
