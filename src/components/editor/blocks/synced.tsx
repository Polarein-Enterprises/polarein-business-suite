"use client";

/*
 * 4B Synced block: embeds a hidden `kind='synced'` page inside its own collaborative BlockNote instance.
 * Two pages pointing at the same `syncedId` co-edit live via Yjs/Hocuspocus; "Unsync" copies the nested
 * blocks into the host page and replaces this synced block.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { Popover as RP } from "radix-ui";
import dynamic from "next/dynamic";
import { useTranslations } from "next-intl";
import { createContext, useContext, useEffect, useState, useTransition, type ComponentType } from "react";
import { createSyncedBlock, getSyncedInfo, listSyncedBlocks } from "@/server/synced-actions";
import type { Level } from "@/lib/access";
import { parseSyncedRef, stripBlockIds, type GenericBlock } from "@/lib/synced-blocks";
import { IconCheck, IconCopy, IconLink, IconLock } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { fieldClass } from "@/components/ui/Input";
import { HostPageContext } from "../components/ComponentBlock";
import { useCopy } from "@/lib/use-copy";

type InnerEditorProps = {
  pageId: string;
  userName: string;
  readOnly?: boolean;
  level?: Level;
  embedded?: boolean;
  onEditor?: (editor: { document?: GenericBlock[] } | null) => void;
};

const NestedEditor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<InnerEditorProps>;
const AncestorSyncedContext = createContext<Set<string>>(new Set());

function SyncedBlockView({
  syncedId,
  label,
  editable,
  onSetSynced,
  onUnsync,
}: {
  syncedId: string;
  label: string;
  editable: boolean;
  onSetSynced: (id: string, label?: string) => void;
  onUnsync: (blocks: GenericBlock[]) => void;
}) {
  const copy = useCopy();
  const t = useTranslations("editor.synced");
  const tp = useTranslations("page.view");
  const hostPageId = useContext(HostPageContext);
  const seen = useContext(AncestorSyncedContext);
  const [info, setInfo] = useState<{ id: string; title: string; level: Level; userName: string; locked: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [existing, setExisting] = useState<{ id: string; title: string }[]>([]);
  const [pasteRef, setPasteRef] = useState("");
  const [innerEditor, setInnerEditor] = useState<{ document?: GenericBlock[] } | null>(null);
  const [pending, start] = useTransition();
  const [creating, startCreate] = useTransition();

  // M2: the hidden synced page is made on the first edit ("Start writing") or comes from "Link existing", never on
  // insert, so an inserted-then-linked or inserted-then-deleted block leaves no orphan behind.
  const create = () =>
    startCreate(async () => {
      if (!hostPageId) return;
      const r = await createSyncedBlock(hostPageId, label || "Synced block");
      if (r.ok) onSetSynced(r.data.id, r.data.title);
      else setError(r.error);
    });

  useEffect(() => {
    if (!syncedId) return;
    if (seen.has(syncedId)) {
      setError("Synced block cycle");
      return;
    }
    let live = true;
    setError(null);
    void getSyncedInfo(syncedId).then((r) => {
      if (!live) return;
      if (r.ok) setInfo(r.data);
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [syncedId, seen]);

  // "Copy & sync": the ref goes to the clipboard; pasting it into any page makes a synced block (Editor.tsx's paste handler).
  const copyRef = async () => {
    if (!syncedId) return;
    if (!(await copy(`#pbs-synced:${syncedId}`))) return setError(t("copyFailed"));
    setCopied(true);
    setTimeout(() => setCopied(false), 1600);
  };

  const openPicker = () => {
    setLinkOpen(true);
    start(async () => {
      const r = await listSyncedBlocks();
      if (r.ok) setExisting(r.data.filter((b) => b.id !== syncedId && !seen.has(b.id)));
    });
  };

  const nextSeen = new Set(seen);
  if (syncedId) nextSeen.add(syncedId);

  return (
    <div
      contentEditable={false}
      className="my-1.5 rounded-md border border-line px-3 py-2 transition-colors hover:border-line-strong focus-within:border-accent"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3 select-none">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink-2">
          <IconLink size={12} />
          {t("title")}
          {info?.locked ? <span className="ml-1 inline-flex items-center gap-1 font-normal text-ink-3"><IconLock size={12} /> {tp("locked")}</span> : null}
        </span>
        <div className="flex items-center gap-1.5">
          {syncedId ? (
            <button
              type="button"
              onClick={() => void copyRef()}
              className="inline-flex h-6 items-center gap-1 rounded-sm px-1.5 text-xs font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
              {copied ? t("copied") : t("copy")}
            </button>
          ) : null}
          {editable ? (
            <RP.Root open={linkOpen} onOpenChange={(o) => (o ? openPicker() : setLinkOpen(false))}>
              <RP.Trigger asChild>
                <button
                  type="button"
                  className="h-6 rounded-sm px-1.5 text-xs font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink data-[state=open]:bg-hover data-[state=open]:text-ink"
                >
                  {t("linkExisting")}
                </button>
              </RP.Trigger>
              <RP.Portal>
                <RP.Content align="end" sideOffset={4} collisionPadding={12} className="pop-in z-50 w-72 max-w-[calc(100vw-24px)] rounded-md bg-overlay p-2 text-sm text-ink shadow-md">
                  <p className="mb-1.5 text-xs text-ink-3">{t("pasteHint")}</p>
                  <form
                    className="mb-2 flex gap-1"
                    onSubmit={(e) => {
                      e.preventDefault();
                      const id = parseSyncedRef(pasteRef);
                      if (id && !seen.has(id)) {
                        onSetSynced(id);
                        setPasteRef("");
                        setLinkOpen(false);
                      }
                    }}
                  >
                    <input
                      value={pasteRef}
                      onChange={(e) => setPasteRef(e.target.value)}
                      placeholder="#pbs-synced:…"
                      aria-label={t("ref")}
                      className={cx(fieldClass, "h-7 min-w-0 flex-1 border-line-input px-2 text-sm")}
                    />
                    <button type="submit" className="h-7 rounded-sm border border-line-strong bg-surface-raised px-2.5 text-sm font-medium text-ink shadow-xs transition-colors hover:bg-hover">
                      {t("link")}
                    </button>
                  </form>
                  <div className="max-h-44 overflow-y-auto">
                    {pending ? <p className="px-2 py-1 text-xs text-ink-3">{t("loading")}</p> : null}
                    {existing.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSetSynced(item.id, item.title);
                          setLinkOpen(false);
                        }}
                        className={cx("flex min-h-8 w-full min-w-0 items-center justify-between gap-2 rounded-sm px-2 text-left text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink")}
                      >
                        <span className="min-w-0 truncate">{item.title}</span>
                        <span className="num shrink-0 text-xs text-ink-3">{item.id.slice(0, 6)}</span>
                      </button>
                    ))}
                    {!pending && !existing.length ? <p className="px-2 py-1 text-xs text-ink-3">{t("noOthers")}</p> : null}
                  </div>
                </RP.Content>
              </RP.Portal>
            </RP.Root>
          ) : null}
          {editable && innerEditor?.document?.length ? (
            <button
              type="button"
              onClick={() => onUnsync(innerEditor.document ?? [])}
              className="h-6 rounded-sm px-1.5 text-xs font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink"
            >
              {t("unsync")}
            </button>
          ) : null}
        </div>
      </div>
      {error ? (
        <p className="py-1 text-sm text-ink-3">{error === "No access" ? t("noAccess") : error === "Synced block cycle" ? t("cycle") : error}</p>
      ) : info ? (
        <AncestorSyncedContext.Provider value={nextSeen}>
          <NestedEditor
            pageId={info.id}
            userName={info.userName}
            readOnly={!editable || info.locked}
            level={info.level}
            embedded
            onEditor={(ed) => setInnerEditor(ed as { document?: GenericBlock[] } | null)}
          />
        </AncestorSyncedContext.Provider>
      ) : !syncedId ? (
        editable ? (
          <button type="button" disabled={creating || !hostPageId} onClick={create} className="-mx-1.5 rounded-sm px-1.5 py-1 text-left text-sm text-ink-3 transition-colors hover:bg-hover hover:text-ink disabled:opacity-45">
            {creating ? t("creating") : t("start")}
          </button>
        ) : (
          <p className="py-1 text-sm text-ink-3">{t("empty")}</p>
        )
      ) : (
        <p className="py-1 text-xs text-ink-3">{t("loadingBlock")}</p>
      )}
    </div>
  );
}

export const syncedBlock = createReactBlockSpec(
  {
    type: "synced",
    propSchema: {
      syncedId: { default: "" },
      label: { default: "" },
    },
    content: "none",
  },
  {
    render: ({ block, editor }) => (
      <SyncedBlockView
        syncedId={block.props.syncedId}
        label={block.props.label}
        editable={editor.isEditable}
        onSetSynced={(syncedId, label) => editor.updateBlock(block, { props: { syncedId, ...(label ? { label } : {}) } })}
        onUnsync={(blocks) => {
          const fresh = stripBlockIds(blocks);
          if (fresh.length) editor.replaceBlocks([block], fresh as never[]);
          else editor.removeBlocks([block]);
        }}
      />
    ),
    toExternalHTML: () => <div data-synced-block />,
  },
);
