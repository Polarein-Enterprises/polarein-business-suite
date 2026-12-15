"use client";

/*
 * Table blocks in pages, after Notion:
 * - `/table` (`inlineTableBlock`): an inline database, one object with its full page (`parentId = hostPageId`, hidden
 *   from the sidebar/search/counts). The block shows the database's own views and remembers which one is open (`viewId`).
 *   A duplicated block (Cmd+D, copy and paste on the page) duplicates the database too, as Notion does, and says so;
 *   a block moved to another page takes its database along (claimInlineDatabase).
 * - `/linked view` (`linkedViewBlock`): lets the author pick any readable database and creates views of its own over it
 *   (`hostPageId`, `hostBlockId`). A duplicated linked block gets its own copy of the view (claimEmbeddedView, M3).
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useCallback, useContext, useEffect, useRef, useState } from "react";
import { BUILTIN_TEMPLATES } from "@/lib/db-templates";
import { EmbeddedDatabaseView } from "@/components/database/EmbeddedDatabaseView";
import { claimInlineDatabase, createInlineTable, createLinkedView, listTablesForLinkedView } from "@/server/linked-view-actions";
import { HostPageContext } from "../components/ComponentBlock";

/** Quick starts for a new inline table: the built-in table templates, Blank first (salary needs its own paired table, so it stays a full-page template). */
const START = BUILTIN_TEMPLATES.filter((t) => t.key !== "salary");

function InlineTableView({
  blockId,
  databaseId,
  hostBlock,
  viewId,
  seed,
  editable,
  getBlock,
  onReady,
  onView,
  onClaimed,
}: {
  blockId: string;
  databaseId: string;
  /** The block that made the database (this block's id unless it was copied or moved here). */
  hostBlock: string;
  getBlock: (id: string) => unknown;
  onClaimed: (databaseId: string, viewId: string) => void;
  viewId: string;
  /** JSON { columns, rows } from "Turn into database" on a simple table; empty for a new table. */
  seed: string;
  editable: boolean;
  onReady: (databaseId: string, viewId: string) => void;
  onView: (viewId: string) => void;
}) {
  const hostPageId = useContext(HostPageContext);
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const claimed = useRef(false);
  // A link from a Sub-table cell (Cmd-click) lands on #db-<id>: the page body renders after load, so scroll once it has.
  useEffect(() => {
    if (!databaseId || window.location.hash !== `#db-${databaseId}`) return;
    const t = setTimeout(() => document.getElementById(`db-${databaseId}`)?.scrollIntoView({ block: "start" }), 600);
    return () => clearTimeout(t);
  }, [databaseId, viewId]);

  const create = useCallback(
    (template?: string) => {
      if (!hostPageId || started.current) return;
      started.current = true;
      setCreating(true);
      void createInlineTable({ hostPageId, hostBlockId: blockId, ...(template ? { template } : {}), ...(seed ? { seed: JSON.parse(seed) } : {}) }).then((r) => {
        if (r.ok) onReady(r.data.databaseId, r.data.viewId);
        else {
          started.current = false;
          setCreating(false);
          setError(r.error);
        }
      });
    },
    [hostPageId, blockId, seed, onReady],
  );
  // A converted plain grid has its columns already: make it at once. A new table asks how to start.
  useEffect(() => {
    if (!viewId && editable && seed) create();
  }, [viewId, editable, seed, create]);

  // A copy of the block (hostBlock is another block's id): copy the database, or follow it if the original is gone.
  useEffect(() => {
    if (!editable || !hostPageId || !databaseId || !hostBlock || hostBlock === blockId || claimed.current) return;
    claimed.current = true;
    void claimInlineDatabase({ databaseId, hostPageId, blockId, original: Boolean(getBlock(hostBlock)) }).then((r) => {
      if (!r.ok) return setError(r.error);
      if (r.data.copied) setNote(`Duplicated the database too: “${r.data.title}” is a separate copy with its own rows.`);
      onClaimed(r.data.databaseId, r.data.viewId);
    });
  }, [editable, hostPageId, databaseId, hostBlock, blockId, getBlock, onClaimed]);
  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 8000);
    return () => clearTimeout(t);
  }, [note]);

  if (error) return <p className="my-1 text-sm text-danger-ink">{error}</p>;
  if (!viewId && (seed || creating || !editable)) return <p className="my-1 text-sm text-ink-3">{editable ? "Creating table…" : "Table not created yet."}</p>;
  if (!viewId)
    return (
      <div contentEditable={false} className="my-2 rounded-md border border-line bg-surface p-3">
        <p className="mb-2 text-sm font-medium text-ink">New table: start from</p>
        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
          {START.map((t) => (
            <button
              key={t.key}
              type="button"
              onClick={() => create(t.key)}
              className="flex min-w-0 flex-col items-start gap-0.5 rounded-sm border border-line-strong bg-surface-raised px-2.5 py-2 text-left shadow-xs transition-colors hover:bg-hover"
            >
              <span className="truncate text-sm font-medium text-ink">
                {t.definition.icon ? `${t.definition.icon} ` : ""}
                {t.name}
              </span>
              <span className="line-clamp-2 text-xs text-ink-3">{t.key === "blank" ? "Name, Status and Tags; add any column type" : t.description}</span>
            </button>
          ))}
        </div>
      </div>
    );
  return (
    <div id={`db-${databaseId}`} contentEditable={false} className="my-2 w-full min-w-0 scroll-mt-20">
      {note ? <p role="status" className="mb-1 text-xs text-ink-3">{note}</p> : null}
      <EmbeddedDatabaseView key={databaseId} databaseId={databaseId} viewId={viewId} compact onSwitch={editable ? onView : undefined} />
    </div>
  );
}

function LinkedViewBlockView({
  blockId,
  viewId,
  databaseId,
  editable,
  onPick,
}: {
  blockId: string;
  viewId: string;
  databaseId: string;
  editable: boolean;
  onPick: (databaseId: string, viewId: string) => void;
}) {
  const hostPageId = useContext(HostPageContext);
  const [tables, setTables] = useState<{ id: string; title: string; iconEmoji: string | null }[]>([]);
  const [loading, setLoading] = useState(!viewId);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (viewId) return;
    let live = true;
    setLoading(true);
    void listTablesForLinkedView().then((r) => {
      if (!live) return;
      setLoading(false);
      if (r.ok) setTables(r.data);
      else setError(r.error);
    });
    return () => {
      live = false;
    };
  }, [viewId]);

  if (viewId) {
    return (
      <div contentEditable={false} className="my-2 w-full min-w-0">
        <EmbeddedDatabaseView viewId={viewId} onSwitch={editable ? (id) => onPick(databaseId, id) : undefined} claim={editable && hostPageId ? { hostPageId, blockId, onClaimed: (id) => onPick(databaseId, id) } : undefined} />
      </div>
    );
  }

  return (
    <div contentEditable={false} className="my-2 rounded-md border border-line bg-surface p-3">
      <p className="mb-2 text-sm font-medium text-ink">Link a table view</p>
      {error ? <p className="text-sm text-danger-ink">{error}</p> : null}
      {loading ? <p className="text-xs text-ink-3">Loading tables…</p> : null}
      {!loading && !tables.length ? <p className="text-xs text-ink-3">No tables available.</p> : null}
      <div className="flex flex-wrap gap-1.5">
        {tables.map((t) => (
          <button
            key={t.id}
            type="button"
            disabled={!editable || !hostPageId}
            onClick={() => {
              if (!hostPageId) return;
              void createLinkedView({ hostPageId, hostBlockId: blockId, databaseId: t.id }).then((r) => {
                if (r.ok) onPick(r.data.databaseId, r.data.viewId);
                else setError(r.error);
              });
            }}
            className="inline-flex h-8 max-w-full min-w-0 items-center gap-1.5 rounded-sm border border-line-strong bg-surface-raised px-2.5 text-sm font-medium text-ink shadow-xs transition-colors hover:bg-hover disabled:opacity-45"
          >
            <span>{t.iconEmoji ?? "🗃️"}</span>
            <span className="truncate">{t.title}</span>
          </button>
        ))}
      </div>
    </div>
  );
}

export const inlineTableBlock = createReactBlockSpec(
  {
    type: "inlineTable",
    propSchema: {
      databaseId: { default: "" },
      viewId: { default: "" },
      seed: { default: "" },
      hostBlock: { default: "" },
    },
    content: "none",
  },
  {
    meta: { selectable: false },
    render: ({ block, editor }) => (
      <InlineTableView
        blockId={block.id}
        databaseId={block.props.databaseId}
        hostBlock={block.props.hostBlock}
        viewId={block.props.viewId}
        seed={block.props.seed}
        editable={editor.isEditable}
        getBlock={(id) => editor.getBlock(id)}
        onReady={(databaseId, viewId) => editor.updateBlock(block, { props: { databaseId, viewId, seed: "", hostBlock: block.id } })}
        onView={(viewId) => editor.updateBlock(block, { props: { viewId } })}
        onClaimed={(databaseId, viewId) => editor.updateBlock(block, { props: { databaseId, viewId, hostBlock: block.id } })}
      />
    ),
    toExternalHTML: () => <p>Inline table (open in PBS to view)</p>,
  },
);

export const linkedViewBlock = createReactBlockSpec(
  {
    type: "linkedView",
    propSchema: {
      databaseId: { default: "" },
      viewId: { default: "" },
    },
    content: "none",
  },
  {
    meta: { selectable: false },
    render: ({ block, editor }) => (
      <LinkedViewBlockView
        blockId={block.id}
        viewId={block.props.viewId}
        databaseId={block.props.databaseId}
        editable={editor.isEditable}
        onPick={(databaseId, viewId) => editor.updateBlock(block, { props: { databaseId, viewId } })}
      />
    ),
    toExternalHTML: () => <p>Linked database view (open in PBS to view)</p>,
  },
);
