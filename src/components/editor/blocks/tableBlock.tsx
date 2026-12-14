"use client";

/*
 * 4B Table blocks in pages:
 * - `/table` (`inlineTableBlock`): creates an inline `database` page (`parentId = hostPageId`, hidden
 *   from the sidebar/search/counts) and mounts its embedded `database_views` row.
 * - `/linked view` (`linkedViewBlock`): lets the author pick any readable database and creates an
 *   independent `database_views` row (`hostPageId`, `hostBlockId`).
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
}: {
  blockId: string;
  viewId: string;
  editable: boolean;
  onReady: (databaseId: string, viewId: string) => void;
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

  if (error) return <p className="my-1 text-sm text-off-track-ink">{error}</p>;
  if (!viewId) return <p className="my-1 text-sm text-ink-3">Creating inline table…</p>;
  return (
    <div contentEditable={false} className="my-2">
      <EmbeddedDatabaseView viewId={viewId} compact />
    </div>
  );
}

function LinkedViewBlockView({
  blockId,
  viewId,
  editable,
  onPick,
}: {
  blockId: string;
  viewId: string;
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
        <EmbeddedDatabaseView viewId={viewId} />
      </div>
    );
  }

  return (
    <div contentEditable={false} className="my-2 rounded-md border border-(--border-hairline) bg-surface/40 p-3">
      <p className="mb-2 text-sm font-medium text-ink">Link a table view</p>
      {error ? <p className="text-sm text-off-track-ink">{error}</p> : null}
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
            className="inline-flex h-8 items-center gap-1.5 rounded-xs border border-line bg-canvas px-2.5 text-sm text-ink-2 hover:border-line-strong hover:text-ink"
          >
            <span>{t.iconEmoji ?? "🗃️"}</span>
            <span>{t.title}</span>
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
        editable={editor.isEditable}
        onPick={(databaseId, viewId) => editor.updateBlock(block, { props: { databaseId, viewId } })}
      />
    ),
    toExternalHTML: () => <p>Linked database view (open in PBS to view)</p>,
  },
);
