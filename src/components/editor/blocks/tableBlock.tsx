"use client";

/*
 * 4B Table blocks in pages:
 * - `/table` (`inlineTableBlock`): creates an inline `database` page (`parentId = hostPageId`, hidden
 *   from the sidebar/search/counts) and mounts its embedded `database_views` row.
 * - `/linked view` (`linkedViewBlock`): lets the author pick any readable database and creates an
 *   independent `database_views` row (`hostPageId`, `hostBlockId`).
 * A duplicated block (Cmd+D, paste) gets its own copy of the view on an editor's first load (claimEmbeddedView, M3).
 * A duplicated inline table keeps showing the same table through its own view: copying every row on Cmd+D would
 * be surprising, and Duplicate page already copies the table.
 */
import { createReactBlockSpec } from "@blocknote/react";
import { useContext, useEffect, useRef, useState } from "react";
import { EmbeddedDatabaseView } from "@/components/database/EmbeddedDatabaseView";
import { createInlineTable, createLinkedView, listTablesForLinkedView } from "@/server/linked-view-actions";
import { HostPageContext } from "../components/ComponentBlock";

function InlineTableView({
  blockId,
  viewId,
  editable,
  onReady,
  onView,
}: {
  blockId: string;
  viewId: string;
  editable: boolean;
  onReady: (databaseId: string, viewId: string) => void;
  onView: (viewId: string) => void;
}) {
  const hostPageId = useContext(HostPageContext);
  const started = useRef(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (viewId || !editable || !hostPageId || started.current) return;
    started.current = true;
    void createInlineTable({ hostPageId, hostBlockId: blockId }).then((r) => {
      if (r.ok) onReady(r.data.databaseId, r.data.viewId);
      else setError(r.error);
    });
  }, [viewId, editable, hostPageId, blockId, onReady]);

  if (error) return <p className="my-1 text-sm text-danger-ink">{error}</p>;
  if (!viewId) return <p className="my-1 text-sm text-ink-3">Creating inline table…</p>;
  return (
    <div contentEditable={false} className="my-2">
      <EmbeddedDatabaseView key={viewId} viewId={viewId} compact claim={editable && hostPageId ? { hostPageId, blockId, onClaimed: onView } : undefined} />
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
      <div contentEditable={false} className="my-2">
        <EmbeddedDatabaseView key={viewId} viewId={viewId} claim={editable && hostPageId ? { hostPageId, blockId, onClaimed: (id) => onPick(databaseId, id) } : undefined} />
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
    },
    content: "none",
  },
  {
    meta: { selectable: false },
    render: ({ block, editor }) => (
      <InlineTableView
        blockId={block.id}
        viewId={block.props.viewId}
        editable={editor.isEditable}
        onReady={(databaseId, viewId) => editor.updateBlock(block, { props: { databaseId, viewId } })}
        onView={(viewId) => editor.updateBlock(block, { props: { viewId } })}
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
