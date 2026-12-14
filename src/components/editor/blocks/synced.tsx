"use client";

/*
 * 4B Synced block: embeds a hidden `kind='synced'` page inside its own collaborative BlockNote instance.
 * Two pages pointing at the same `syncedId` co-edit live via Yjs/Hocuspocus; "Unsync" copies the nested
 * blocks into the host page and replaces this synced block.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { Popover as RP } from "radix-ui";
import dynamic from "next/dynamic";
import { createContext, useContext, useEffect, useRef, useState, useTransition, type ComponentType } from "react";
import { createSyncedBlock, getSyncedInfo, listSyncedBlocks } from "@/server/synced-actions";
import type { Level } from "@/lib/access";
import { parseSyncedRef, stripBlockIds, type GenericBlock } from "@/lib/synced-blocks";
import { IconCheck, IconCopy, IconLink } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { HostPageContext } from "../components/ComponentBlock";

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
  const hostPageId = useContext(HostPageContext);
  const seen = useContext(AncestorSyncedContext);
  const creating = useRef(false);
  const [info, setInfo] = useState<{ id: string; title: string; level: Level; userName: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [linkOpen, setLinkOpen] = useState(false);
  const [existing, setExisting] = useState<{ id: string; title: string }[]>([]);
  const [pasteRef, setPasteRef] = useState("");
  const [innerEditor, setInnerEditor] = useState<{ document?: GenericBlock[] } | null>(null);
  const [pending, start] = useTransition();

  useEffect(() => {
    if (syncedId || !editable || !hostPageId || creating.current) return;
    creating.current = true;
    void createSyncedBlock(hostPageId, label || "Synced block").then((r) => {
      if (r.ok) {
        onSetSynced(r.data.id, r.data.title);
      } else {
        setError(r.error);
      }
    });
  }, [syncedId, editable, hostPageId, label, onSetSynced]);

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

  const copyRef = async () => {
    if (!syncedId) return;
    const ref = `#pbs-synced:${syncedId}`;
    try {
      await navigator.clipboard.writeText(ref);
      localStorage.setItem("pbs:last-synced", syncedId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    } catch {
      localStorage.setItem("pbs:last-synced", syncedId);
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    }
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
      className="my-1.5 rounded-md border border-(--border-hairline) bg-surface/40 px-3 py-2"
    >
      <div className="mb-1.5 flex flex-wrap items-center justify-between gap-2 text-xs text-ink-3 select-none">
        <span className="inline-flex items-center gap-1.5 font-medium text-ink-2">
          <IconLink size={12} />
          Synced block
        </span>
        <div className="flex items-center gap-1.5">
          {syncedId ? (
            <button
              type="button"
              onClick={() => void copyRef()}
              className="inline-flex items-center gap-1 rounded px-1.5 py-0.5 text-xs text-ink-3 hover:bg-(--bg-hover) hover:text-ink"
            >
              {copied ? <IconCheck size={12} /> : <IconCopy size={12} />}
              {copied ? "Copied ref" : "Copy & sync"}
            </button>
          ) : null}
          {editable ? (
            <RP.Root open={linkOpen} onOpenChange={(o) => (o ? openPicker() : setLinkOpen(false))}>
              <RP.Trigger asChild>
                <button
                  type="button"
                  className="rounded px-1.5 py-0.5 text-xs text-ink-3 hover:bg-(--bg-hover) hover:text-ink"
                >
                  Link existing
                </button>
              </RP.Trigger>
              <RP.Portal>
                <RP.Content align="end" sideOffset={4} className="z-50 w-72 rounded-md border border-(--border-hairline) bg-elevated p-2 shadow-lg">
                  <p className="mb-1.5 text-xs text-ink-3">Paste a synced ref (`#pbs-synced:…`) or pick one:</p>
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
                      className="h-7 flex-1 rounded border border-(--border-hairline) bg-transparent px-2 text-xs text-ink outline-none"
                    />
                    <button type="submit" className="rounded bg-(--accent) px-2 text-xs text-white">
                      Link
                    </button>
                  </form>
                  <div className="max-h-44 overflow-y-auto">
                    {pending ? <p className="px-2 py-1 text-xs text-ink-3">Loading…</p> : null}
                    {existing.map((item) => (
                      <button
                        key={item.id}
                        type="button"
                        onClick={() => {
                          onSetSynced(item.id, item.title);
                          setLinkOpen(false);
                        }}
                        className={cx("flex w-full items-center justify-between rounded px-2 py-1 text-left text-xs text-ink-2 hover:bg-(--bg-hover) hover:text-ink")}
                      >
                        <span className="truncate">{item.title}</span>
                        <span className="text-xs text-ink-3">{item.id.slice(0, 6)}</span>
                      </button>
                    ))}
                    {!pending && !existing.length ? <p className="px-2 py-1 text-xs text-ink-3">No other synced blocks.</p> : null}
                  </div>
                </RP.Content>
              </RP.Portal>
            </RP.Root>
          ) : null}
          {editable && innerEditor?.document?.length ? (
            <button
              type="button"
              onClick={() => onUnsync(innerEditor.document ?? [])}
              className="rounded px-1.5 py-0.5 text-xs text-ink-3 hover:bg-(--bg-hover) hover:text-ink"
            >
              Unsync
            </button>
          ) : null}
        </div>
      </div>
      {error ? (
        <p className="py-1 text-sm text-ink-3">{error === "No access" ? "No access to this synced block." : error}</p>
      ) : info ? (
        <AncestorSyncedContext.Provider value={nextSeen}>
          <NestedEditor
            pageId={info.id}
            userName={info.userName}
            readOnly={!editable}
            level={info.level}
            embedded
            onEditor={(ed) => setInnerEditor(ed as { document?: GenericBlock[] } | null)}
          />
        </AncestorSyncedContext.Provider>
      ) : (
        <p className="py-1 text-xs text-ink-3">Loading synced block…</p>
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
