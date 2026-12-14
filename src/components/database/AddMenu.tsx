"use client";

/*
 * The "+" menu wherever something can be added to a teamspace, My pages or a page: "Page", or "Table ▸"
 * with the built-in templates and the workspace's saved ones. Opens on hover (150 ms intent), click, tap,
 * or Enter/Space/Arrow down on the focused trigger; stays open while the pointer is over it.
 */
import { DropdownMenu as DM } from "radix-ui";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState, useTransition, type PointerEvent, type ReactNode } from "react";
import { createDatabase, deleteDbTemplate, listDbTemplates, renameDbTemplate } from "@/server/database-actions";
import { createPage, setTeamspaceShowProgress } from "@/server/actions";
import { Button } from "@/components/ui/Button";
import { Dialog, DialogClose } from "@/components/ui/Dialog";
import { Field, Input } from "@/components/ui/Input";
import { IconCheck, IconChevronRight, IconDashboard, IconPage, IconPencil, IconTable, IconTrash } from "@/components/ui/icons";
import { createDashboard } from "@/server/dashboard-actions";
import { BUILTIN_TEMPLATES } from "@/lib/db-templates";
import { BUILTIN_PAGE_TEMPLATES } from "@/lib/page-templates";
import { createPageFromTemplate, deletePageTemplate, listPageTemplates, renamePageTemplate } from "@/server/page-tools";
import { ImportSpreadsheetDialog } from "./ImportSpreadsheetDialog";

type Saved = Awaited<ReturnType<typeof listDbTemplates>>[number];
let savedCache: Saved[] | null = null;
type SavedPage = Awaited<ReturnType<typeof listPageTemplates>>[number];
let savedPagesCache: SavedPage[] | null = null;
/** A saved table or page template, for the shared rename and delete dialogs. */
type AnySaved = { kind: "table" | "page"; id: string; name: string };

export const menuClass = "pop-in z-50 min-w-48 rounded-md border border-line bg-canvas p-1";
export const itemClass = "flex min-h-(--row-menu) cursor-default items-center gap-2.5 rounded-xs px-2.5 text-base text-ink-2 outline-none data-[highlighted]:text-ink data-[disabled]:opacity-45";

/** `showProgress` (teamspace headers only) adds the "Progress bar" toggle for that teamspace. */
export function AddMenu({
  teamspaceId = null,
  parentId = null,
  showProgress,
  trigger,
  onCreated,
}: {
  teamspaceId?: string | null;
  parentId?: string | null;
  showProgress?: boolean;
  trigger: ReactNode;
  onCreated?: () => void;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState<Saved[] | null>(savedCache);
  const [savedPages, setSavedPages] = useState<SavedPage[] | null>(savedPagesCache);
  const [renaming, setRenaming] = useState<AnySaved | null>(null);
  const [deleting, setDeleting] = useState<AnySaved | null>(null);
  const [importing, setImporting] = useState(false);
  const [pending, start] = useTransition();
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

  const refresh = () => Promise.all([listDbTemplates().then((t) => setSaved((savedCache = t))), listPageTemplates().then((t) => setSavedPages((savedPagesCache = t)))]);
  useEffect(() => {
    if (open) void refresh();
  }, [open]);
  useEffect(() => () => clearTimeout(timer.current), []);

  const later = (v: boolean) => {
    clearTimeout(timer.current);
    timer.current = setTimeout(() => setOpen(v), v ? 150 : 200);
  };
  const hover = {
    onPointerEnter: (e: PointerEvent) => e.pointerType === "mouse" && later(true),
    onPointerLeave: (e: PointerEvent) => e.pointerType === "mouse" && later(false),
  };

  const make = (template?: string, pageTemplate?: string) =>
    start(async () => {
      const r = pageTemplate
        ? await createPageFromTemplate({ teamspaceId, parentId, template: pageTemplate })
        : template
          ? await createDatabase({ teamspaceId, parentId, template })
          : await createPage({ teamspaceId, parentId });
      if (!r.ok) return alert(r.error);
      onCreated?.();
      router.push(`/p/${r.data}`);
    });

  return (
    <>
      <DM.Root open={open} onOpenChange={setOpen} modal={false}>
        <DM.Trigger
          asChild
          disabled={pending}
          {...hover}
          onPointerDown={(e) => {
            // A mouse click always opens (a hover may have opened it already); touch keeps Radix's tap toggle.
            if (e.pointerType !== "mouse") return;
            e.preventDefault();
            clearTimeout(timer.current);
            setOpen(true);
          }}
        >
          {trigger}
        </DM.Trigger>
        <DM.Portal>
          <DM.Content align="start" sideOffset={4} className={menuClass} {...hover}>
            <DM.Sub>
              <DM.SubTrigger className={`${itemClass} data-[state=open]:text-ink`}>
                <IconPage size={15} /> <span className="flex-1">Page</span> <IconChevronRight size={14} className="text-ink-3" />
              </DM.SubTrigger>
              <DM.Portal>
                <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} max-h-[min(560px,80dvh)] w-80 overflow-y-auto`} {...hover}>
                  <DM.Item className={`${itemClass} items-start py-1.5`} textValue="Blank" onSelect={() => make()}>
                    <IconPage size={15} className="mt-0.5 shrink-0" />
                    <span className="flex min-w-0 flex-col">
                      <span>Blank</span>
                      <span className="truncate text-sm text-ink-3">An empty page</span>
                    </span>
                  </DM.Item>
                  {BUILTIN_PAGE_TEMPLATES.map((t) => (
                    <DM.Item key={t.key} className={`${itemClass} items-start py-1.5`} textValue={t.name} onSelect={() => make(undefined, t.key)}>
                      <span className="w-4 shrink-0 pt-px text-center text-sm">{t.icon}</span>
                      <span className="flex min-w-0 flex-col">
                        <span>{t.name}</span>
                        <span className="truncate text-sm text-ink-3">{t.description}</span>
                      </span>
                    </DM.Item>
                  ))}
                  {savedPages?.length ? (
                    <>
                      <DM.Separator className="my-1 h-px bg-line" />
                      <DM.Label className="px-2.5 py-1 text-xs text-ink-3">Saved templates</DM.Label>
                      {savedPages.map((t) => (
                        <div key={t.id} className="group flex items-start">
                          <DM.Item className={`${itemClass} min-w-0 flex-1 items-start py-1.5`} textValue={t.name} onSelect={() => make(undefined, t.id)}>
                            <span className="w-4 shrink-0 pt-px text-center text-sm">{t.icon ?? <IconPage size={15} className="inline" />}</span>
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate">{t.name}</span>
                              {t.subpages ? <span className="truncate text-sm text-ink-3">With {t.subpages} subpage{t.subpages === 1 ? "" : "s"}</span> : null}
                            </span>
                          </DM.Item>
                          <DM.Item
                            aria-label={`Rename ${t.name}`}
                            className={`${itemClass} size-8 justify-center px-0 opacity-0 group-hover:opacity-100 data-[highlighted]:opacity-100`}
                            onSelect={() => setRenaming({ kind: "page", id: t.id, name: t.name })}
                          >
                            <IconPencil size={14} />
                          </DM.Item>
                          {t.mine ? (
                            <DM.Item
                              aria-label={`Delete ${t.name}`}
                              className={`${itemClass} size-8 justify-center px-0 opacity-0 group-hover:opacity-100 data-[highlighted]:opacity-100`}
                              onSelect={() => setDeleting({ kind: "page", id: t.id, name: t.name })}
                            >
                              <IconTrash size={14} />
                            </DM.Item>
                          ) : null}
                        </div>
                      ))}
                    </>
                  ) : null}
                </DM.SubContent>
              </DM.Portal>
            </DM.Sub>
            <DM.Item
              className={itemClass}
              onSelect={() =>
                start(async () => {
                  const r = await createDashboard({ teamspaceId, parentId });
                  if (r.ok) {
                    onCreated?.();
                    router.push(`/p/${r.data}`);
                  }
                })
              }
            >
              <IconDashboard size={15} /> Dashboard
            </DM.Item>
            <DM.Item className={itemClass} onSelect={() => setImporting(true)}>
              <IconTable size={15} /> Import CSV / Excel…
            </DM.Item>
            <DM.Sub>
              <DM.SubTrigger className={`${itemClass} data-[state=open]:text-ink`}>
                <IconTable size={15} /> <span className="flex-1">Table</span> <IconChevronRight size={14} className="text-ink-3" />
              </DM.SubTrigger>
              <DM.Portal>
                <DM.SubContent sideOffset={6} alignOffset={-5} collisionPadding={12} className={`${menuClass} max-h-[min(560px,80dvh)] w-80 overflow-y-auto`} {...hover}>
                  {BUILTIN_TEMPLATES.map((t) => (
                    <DM.Item key={t.key} className={`${itemClass} items-start py-1.5`} textValue={t.name} onSelect={() => make(t.key)}>
                      <span className="w-4 shrink-0 pt-px text-center text-sm">{t.definition.icon ?? <IconTable size={15} className="inline" />}</span>
                      <span className="flex min-w-0 flex-col">
                        <span>{t.name}</span>
                        <span className="truncate text-sm text-ink-3">{t.description}</span>
                      </span>
                    </DM.Item>
                  ))}
                  {saved?.length ? (
                    <>
                      <DM.Separator className="my-1 h-px bg-line" />
                      <DM.Label className="px-2.5 py-1 text-xs text-ink-3">Saved templates</DM.Label>
                      {saved.map((t) => (
                        <div key={t.id} className="group flex items-start">
                          <DM.Item className={`${itemClass} min-w-0 flex-1 items-start py-1.5`} textValue={t.name} onSelect={() => make(t.id)}>
                            <IconTable size={15} className="mt-0.5 shrink-0" />
                            <span className="flex min-w-0 flex-col">
                              <span className="truncate">{t.name}</span>
                              {t.description ? <span className="truncate text-sm text-ink-3">{t.description}</span> : null}
                            </span>
                          </DM.Item>
                          <DM.Item
                            aria-label={`Rename ${t.name}`}
                            className={`${itemClass} size-8 justify-center px-0 opacity-0 group-hover:opacity-100 data-[highlighted]:opacity-100`}
                            onSelect={() => setRenaming({ kind: "table", id: t.id, name: t.name })}
                          >
                            <IconPencil size={14} />
                          </DM.Item>
                          {t.mine ? (
                            <DM.Item
                              aria-label={`Delete ${t.name}`}
                              className={`${itemClass} size-8 justify-center px-0 opacity-0 group-hover:opacity-100 data-[highlighted]:opacity-100`}
                              onSelect={() => setDeleting({ kind: "table", id: t.id, name: t.name })}
                            >
                              <IconTrash size={14} />
                            </DM.Item>
                          ) : null}
                        </div>
                      ))}
                    </>
                  ) : null}
                </DM.SubContent>
              </DM.Portal>
            </DM.Sub>
            <DM.Item
              className={itemClass}
              onSelect={() =>
                start(async () => {
                  const r = await createDashboard({ teamspaceId, parentId });
                  if (r.ok) {
                    onCreated?.();
                    router.push(`/p/${r.data}`);
                  }
                })
              }
            >
              <IconDashboard size={15} /> Dashboard
            </DM.Item>
            <DM.Item className={itemClass} onSelect={() => setImporting(true)}>
              <IconTable size={15} /> Import CSV / Excel…
            </DM.Item>
            {teamspaceId && showProgress !== undefined ? (
              <>
                <DM.Separator className="my-1 h-px bg-line" />
                <DM.CheckboxItem
                  className={itemClass}
                  checked={showProgress}
                  onCheckedChange={(on) => start(async () => void (await setTeamspaceShowProgress(teamspaceId, on === true)))}
                >
                  <span className="grid w-[15px] place-items-center">
                    <DM.ItemIndicator>
                      <IconCheck size={14} />
                    </DM.ItemIndicator>
                  </span>
                  Progress bar
                </DM.CheckboxItem>
              </>
            ) : null}
          </DM.Content>
        </DM.Portal>
      </DM.Root>
      {renaming ? <RenameTemplate key={renaming.id} template={renaming} onDone={() => (setRenaming(null), void refresh())} /> : null}
      <ImportSpreadsheetDialog open={importing} onOpenChange={setImporting} teamspaceId={teamspaceId} parentId={parentId} />
      <Dialog
        open={Boolean(deleting)}
        onOpenChange={(o) => !o && setDeleting(null)}
        title="Delete template?"
        description={`“${deleting?.name}” will be removed for everyone in the workspace. ${deleting?.kind === "page" ? "Pages" : "Tables"} made from it stay as they are.`}
        footer={
          <>
            <Button variant="ghost" onClick={() => setDeleting(null)}>
              Cancel
            </Button>
            <Button
              variant="danger"
              onClick={() =>
                start(async () => {
                  const r = deleting!.kind === "page" ? await deletePageTemplate(deleting!.id) : await deleteDbTemplate(deleting!.id);
                  if (!r.ok) alert(r.error);
                  setDeleting(null);
                  await refresh();
                })
              }
            >
              Delete
            </Button>
          </>
        }
      />
    </>
  );
}

function RenameTemplate({ template, onDone }: { template: AnySaved; onDone: () => void }) {
  const [name, setName] = useState(template.name);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const save = () =>
    start(async () => {
      const r = template.kind === "page" ? await renamePageTemplate(template.id, name) : await renameDbTemplate(template.id, name);
      if (!r.ok) return setError(r.error);
      onDone();
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onDone()}
      title="Rename template"
      footer={
        <>
          <DialogClose asChild>
            <Button variant="ghost">Cancel</Button>
          </DialogClose>
          <Button variant="primary" onClick={save} disabled={pending}>
            Save
          </Button>
        </>
      }
    >
      <form onSubmit={(e) => (e.preventDefault(), save())}>
        <Field label="Name" error={error}>
          {(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} maxLength={100} autoFocus />}
        </Field>
      </form>
    </Dialog>
  );
}
