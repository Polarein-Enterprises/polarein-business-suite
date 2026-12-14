"use client";

/*
 * /templates: page and table templates, saved ones first, then built-ins, then saved page components. Search, filter (All / Pages /
 * Tables, Mine), and per template Preview (side sheet), Use (pick a destination, then open it), and for
 * your own saved ones Rename, Edit description and Delete. Actions reuse page-tools.ts and database-actions.ts.
 */
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { createDatabase, deleteDbTemplate, renameDbTemplate } from "@/server/database-actions";
import { createPageFromTemplate, deletePageTemplate, renamePageTemplate } from "@/server/page-tools";
import { previewTemplate, setTemplateDescription, type TemplatePreview, type TemplateRow } from "@/server/templates";
import { deleteSavedComponent, renameSavedComponent } from "@/server/component-actions";
import { Destinations } from "@/components/page-tools/Destinations";
import { frame } from "@/components/page-tools/HistoryPanel";
import { menuClass, itemClass } from "@/components/database/AddMenu";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog, DialogClose, Sheet } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { IconMore, IconPage, IconSearch, IconTable, IconTemplate } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { SkeletonGroup, SkeletonText } from "@/components/ui/Skeleton";

type Kind = TemplateRow["kind"];
type Open = { what: "use" | "rename" | "describe" | "delete" | "preview"; row: TemplateRow } | null;

const SECTIONS: [Kind, string][] = [
  ["page", "Page templates"],
  ["table", "Table templates"],
  ["component", "Components"],
];
const FILTERS: [Kind | "all", string][] = [
  ["all", "All"],
  ["page", "Pages"],
  ["table", "Tables"],
  ["component", "Components"],
];
const tabClass = "h-8 border-b-2 border-transparent px-1 text-sm font-medium text-ink-3 transition-colors hover:text-ink aria-pressed:border-accent aria-pressed:text-ink";
const day = (iso: string) => new Date(iso).toLocaleDateString("en-IN", { dateStyle: "medium" });
const ErrorText = ({ text }: { text?: string }) =>
  text ? (
    <p role="alert" className="text-sm text-danger-ink">
      {text}
    </p>
  ) : null;

export function TemplatesView({ rows }: { rows: TemplateRow[] }) {
  const [q, setQ] = useState("");
  const [filter, setFilter] = useState<Kind | "all">("all");
  const [mine, setMine] = useState(false);
  const [open, setOpen] = useState<Open>(null);
  const query = q.trim().toLowerCase();
  const shown = rows.filter((r) => (filter === "all" || r.kind === filter) && (!mine || r.mine) && (!query || `${r.name} ${r.description ?? ""} ${r.preview}`.toLowerCase().includes(query)));
  const close = () => setOpen(null);

  return (
    <div className="flex flex-col gap-6">
      {rows.some((r) => !r.builtin) ? null : <p className="text-sm text-ink-3">No saved templates yet. Save a page or table as a template from its ⋯ menu.</p>}
      <div className="flex flex-wrap items-center gap-x-5 gap-y-3">
        <div className="relative min-w-56 flex-1">
          <IconSearch size={15} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-ink-3" />
          <Input type="search" value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search templates" aria-label="Search templates" className="pl-8 min-[768px]:pl-8" />
        </div>
        <div role="group" aria-label="Show" className="flex gap-3">
          {FILTERS.map(([key, label]) => (
            <button key={key} type="button" aria-pressed={filter === key} onClick={() => setFilter(key)} className={tabClass}>
              {label}
            </button>
          ))}
          <span aria-hidden className="w-px self-stretch bg-line" />
          <button type="button" aria-pressed={mine} onClick={() => setMine(!mine)} className={tabClass}>
            Mine
          </button>
        </div>
      </div>

      {SECTIONS.filter(([kind]) => filter === "all" || filter === kind).map(([kind, title]) => {
        const list = shown.filter((r) => r.kind === kind);
        return (
          <section key={kind} aria-label={title} className="flex flex-col gap-3">
            <h2 className="text-md font-semibold text-ink">{title}</h2>
            {list.length ? (
              <ul className="grid gap-3 min-[640px]:grid-cols-2">
                {list.map((r, i) => (
                  <Row key={`${r.kind}:${r.id}`} row={r} index={i} onOpen={(what) => setOpen({ what, row: r })} />
                ))}
              </ul>
            ) : (
              <p className="text-sm text-ink-3">
                {kind === "component"
                  ? query
                    ? `No components match “${q}”.`
                    : "None saved yet. On a page, select blocks and use + Component ▸ Save selection, or a block's ⋮⋮ menu ▸ Save as component."
                  : query
                    ? `No ${kind} templates match “${q}”.`
                    : mine
                      ? `You haven't saved a ${kind} template. Save one from its ⋯ menu.`
                      : "None yet."}
              </p>
            )}
          </section>
        );
      })}

      {open?.what === "use" ? <UseDialog row={open.row} onClose={close} /> : null}
      {open?.what === "preview" ? <PreviewSheet row={open.row} onClose={close} onUse={() => setOpen({ what: "use", row: open.row })} /> : null}
      {open?.what === "rename" ? <TextDialog row={open.row} field="name" onClose={close} /> : null}
      {open?.what === "describe" ? <TextDialog row={open.row} field="description" onClose={close} /> : null}
      {open?.what === "delete" ? <DeleteDialog row={open.row} onClose={close} /> : null}
    </div>
  );
}

function Row({ row: r, index, onOpen }: { row: TemplateRow; index: number; onOpen: (what: NonNullable<Open>["what"]) => void }) {
  const Fallback = r.kind === "page" ? IconPage : r.kind === "table" ? IconTable : IconTemplate;
  const meta = [r.creator ?? (r.builtin ? null : "Someone"), r.createdAt ? day(r.createdAt) : null, r.subpages ? `${r.subpages} subpage${r.subpages === 1 ? "" : "s"}` : null].filter(Boolean).join(" · ");
  return (
    <li style={{ "--i": index } as React.CSSProperties} className="enter flex min-w-0 flex-col gap-3 rounded-md border border-line bg-surface-raised p-4 shadow-xs transition-[box-shadow,border-color] hover:border-line-strong hover:shadow-sm">
      <div className="flex min-w-0 items-start gap-3">
        <span className="flex h-6 w-5 shrink-0 items-center justify-center text-base">{r.icon ?? <Fallback size={16} className="text-ink-3" />}</span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <div className="flex min-w-0 items-center gap-2">
            <button type="button" onClick={() => onOpen("preview")} className="truncate rounded-xs text-left text-base font-medium text-ink hover:underline hover:decoration-ink-3 hover:underline-offset-4">
              {r.name}
            </button>
            {r.builtin ? <span className="shrink-0 rounded-xs bg-hover px-1.5 text-xs leading-5 font-medium text-ink-3">Built-in</span> : null}
          </div>
          {r.description ? <p className="truncate text-sm text-ink-2">{r.description}</p> : null}
          {r.preview ? <p className="truncate text-sm text-ink-3">{r.preview}</p> : null}
        </div>
      </div>
      <div className="mt-auto flex min-w-0 items-center gap-1">
        <p className="num min-w-0 flex-1 truncate text-sm text-ink-3">{meta}</p>
        <Button size="sm" variant="ghost" onClick={() => onOpen("preview")}>
          Preview
        </Button>
        {r.kind === "component" ? null : (
          <Button size="sm" onClick={() => onOpen("use")}>
            Use
          </Button>
        )}
        {r.mine ? (
          <DM.Root modal={false}>
            <DM.Trigger asChild>
              <IconButton size="sm" label={`More for ${r.name}`} icon={<IconMore size={16} />} />
            </DM.Trigger>
            <DM.Portal>
              <DM.Content align="end" sideOffset={4} collisionPadding={12} className={menuClass}>
                <DM.Item className={itemClass} onSelect={() => onOpen("rename")}>
                  Rename
                </DM.Item>
                <DM.Item className={itemClass} onSelect={() => onOpen("describe")}>
                  Edit description
                </DM.Item>
                <DM.Item className={itemClass} onSelect={() => onOpen("delete")}>
                  Delete
                </DM.Item>
              </DM.Content>
            </DM.Portal>
          </DM.Root>
        ) : null}
      </div>
    </li>
  );
}

function UseDialog({ row, onClose }: { row: TemplateRow; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <Dialog open onOpenChange={(o) => !o && onClose()} title={`Use “${row.name}”`} description={`Choose where the new ${row.kind === "page" ? "page" : "table"} goes. It opens when it's ready.`}>
      <div className={cx("flex flex-col gap-2", pending && "pointer-events-none opacity-45")}>
        <Destinations
          onSelect={(d) =>
            start(async () => {
              setError(undefined);
              const input = { teamspaceId: d.teamspaceId, parentId: d.parentId, template: row.id };
              const r = row.kind === "page" ? await createPageFromTemplate(input) : await createDatabase(input);
              if (!r.ok) return setError(r.error);
              router.push(`/p/${r.data}`);
            })
          }
        />
        {pending ? <p className="text-sm text-ink-3">Creating…</p> : null}
        <ErrorText text={error} />
      </div>
    </Dialog>
  );
}

function PreviewSheet({ row, onClose, onUse }: { row: TemplateRow; onClose: () => void; onUse: () => void }) {
  const [preview, setPreview] = useState<TemplatePreview | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void previewTemplate(row.kind, row.id).then((p) => live && setPreview(p), () => live && setPreview(null));
    return () => void (live = false);
  }, [row.kind, row.id]);
  return (
    <Sheet
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        <span className="flex items-center gap-2">
          {row.icon ? <span>{row.icon}</span> : null}
          {row.name}
        </span>
      }
      description={row.description ?? (row.builtin ? "Built-in template" : undefined)}
      className="sm:w-[560px]"
      footer={
        row.kind === "component" ? (
          <p className="text-sm text-ink-3">Insert it on any page from + Component ▸ My components.</p>
        ) : (
          <Button variant="primary" onClick={onUse}>
            Use template
          </Button>
        )
      }
    >
      {/* The preview's own shape per kind: the page frame, block rows, or the table with its row count under it. */}
      {preview === undefined ? (
        <SkeletonGroup label="Loading preview…">
          {row.kind === "page" ? (
            <div className="h-[min(560px,60dvh)] w-full rounded-md border border-line p-4">
              <SkeletonText lines={6} className="text-base" gap="8px" />
            </div>
          ) : row.kind === "component" ? (
            <div className="flex flex-col">
              {[0, 1, 2].map((i) => (
                <SkeletonText key={i} lines={1} className="border-b border-line py-2 text-base" />
              ))}
            </div>
          ) : (
            <div className="flex flex-col gap-4">
              <div className="flex flex-col rounded-md border border-line">
                {[0, 1, 2, 3, 4].map((i) => (
                  <SkeletonText key={i} lines={1} className={cx("border-b border-line px-3 text-sm last:border-b-0", i ? "py-1.5" : "py-2")} />
                ))}
              </div>
              <SkeletonText lines={1} className="w-32 text-sm" />
            </div>
          )}
        </SkeletonGroup>
      ) : null}
      {preview === null ? <p className="text-sm text-ink-3">This template no longer exists.</p> : null}
      {preview && "html" in preview ? (
        <iframe title={`Preview of ${row.name}`} sandbox="" srcDoc={frame(preview.html || "<p style='color:#888'>This template is empty.</p>")} className="h-[min(560px,60dvh)] w-full rounded-md border border-line" />
      ) : null}
      {preview && "blocks" in preview ? (
        <ol className="flex flex-col">
          {preview.blocks.map((b, i) => (
            <li key={i} className="border-b border-line py-2 text-base text-ink-2">
              {b}
            </li>
          ))}
        </ol>
      ) : null}
      {preview && "columns" in preview ? (
        <div className="flex flex-col gap-4">
          <div className="overflow-x-auto rounded-md border border-line">
            <table className="w-full text-left text-sm">
              <thead>
                <tr>
                  {preview.columns.map((c) => (
                    <th key={c.name} className="border-b border-line px-3 py-2 font-medium whitespace-nowrap text-ink">
                      {c.name}
                      <span className="ml-1.5 text-xs font-normal text-ink-3">{c.type}</span>
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {preview.rows.slice(0, 20).map((title, i) => (
                  <tr key={i}>
                    <td className="border-b border-line px-3 py-1.5 text-ink-2">{title || "Untitled"}</td>
                    {preview.columns.slice(1).map((c) => (
                      <td key={c.name} className="border-b border-line" />
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="text-sm text-ink-3">{preview.rows.length ? `${preview.rows.length} row${preview.rows.length === 1 ? "" : "s"} included.` : "Columns only, no rows."}</p>
        </div>
      ) : null}
    </Sheet>
  );
}

function TextDialog({ row, field, onClose }: { row: TemplateRow; field: "name" | "description"; onClose: () => void }) {
  const router = useRouter();
  const [value, setValue] = useState((field === "name" ? row.name : row.description) ?? "");
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  const save = () =>
    start(async () => {
      const r =
        field === "description"
          ? await setTemplateDescription(row.kind, row.id, value)
          : row.kind === "page"
            ? await renamePageTemplate(row.id, value)
            : row.kind === "table"
              ? await renameDbTemplate(row.id, value)
              : await renameSavedComponent(row.id, value);
      if (!r.ok) return setError(r.error);
      onClose();
      router.refresh();
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={field === "name" ? "Rename template" : "Edit description"}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="primary" disabled={pending || (field === "name" && !value.trim())} onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => (e.preventDefault(), save())} className="flex flex-col gap-2">
        <Input
          value={value}
          onChange={(e) => (setValue(e.target.value), setError(undefined))}
          maxLength={field === "name" ? 100 : 200}
          placeholder={field === "name" ? "Template name" : "What it's for, in one line"}
          aria-label={field === "name" ? "Template name" : "Description"}
          autoFocus
          onFocus={(e) => e.currentTarget.select()}
        />
        <ErrorText text={error} />
      </form>
    </Dialog>
  );
}

function DeleteDialog({ row, onClose }: { row: TemplateRow; onClose: () => void }) {
  const router = useRouter();
  const [pending, start] = useTransition();
  const [error, setError] = useState<string>();
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title="Delete template?"
      description={`“${row.name}” will be deleted for everyone. Pages and tables made from it stay. This can't be undone.`}
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button
            variant="danger"
            disabled={pending}
            onClick={() =>
              start(async () => {
                const r = row.kind === "page" ? await deletePageTemplate(row.id) : row.kind === "table" ? await deleteDbTemplate(row.id) : await deleteSavedComponent(row.id);
                if (!r.ok) return setError(r.error);
                onClose();
                router.refresh();
              })
            }
          >
            Delete
          </Button>
        </>
      }
    >
      <ErrorText text={error} />
    </Dialog>
  );
}
