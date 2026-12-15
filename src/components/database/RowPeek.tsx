"use client";

/*
 * 7.2 row peek (PBS-7.2.1 `row_open_mode`, workspace-plan 3A): a table row opened over its view, in a side sheet
 * or a centred dialog, with the row page's title, properties and editor. Escape, the backdrop or × closes it;
 * "Open as page" goes to the full page. Property edits go through RowProps (setCell), whose refresh re-runs the
 * view behind; the title goes through `onTitle`, the view's optimistic edit.
 */
import dynamic from "next/dynamic";
import Link from "next/link";
import { useEffect, useState, type ComponentType } from "react";
import { getEditorDirectory } from "@/server/editor-actions";
import type { TableRow } from "@/server/views";
import type { Prop } from "@/lib/props/types";
import type { Level } from "@/lib/access";
import { Dialog, Sheet } from "@/components/ui/Dialog";
import { cx } from "@/components/ui/cx";
import { IconArrowUpRight } from "@/components/ui/icons";
import { RepeatMenu } from "./RepeatMenu";
import { RowProps } from "./RowProps";
import { TitleInput, type Person } from "./cells";

const Editor = dynamic(() => import("@/components/page/Editor"), { ssr: false }) as ComponentType<{ pageId: string; userName: string; level?: Level }>;

/** The editor's collab cursor shows my name; fetched once per tab, the first time a peek opens. */
let myName: Promise<string> | null = null;
function useMyName() {
  const [name, setName] = useState<string | null>(null);
  useEffect(() => {
    myName ??= getEditorDirectory().then((d) => d.me.name, () => "");
    let live = true;
    void myName.then((n) => live && setName(n));
    return () => void (live = false);
  }, []);
  return name;
}

export function RowPeek({
  row,
  props,
  people,
  mode,
  readOnly,
  onTitle,
  onClose,
}: {
  row: TableRow;
  props: Prop[];
  people: Person[];
  mode: "side" | "center";
  readOnly: boolean;
  onTitle: (title: string) => void;
  onClose: () => void;
}) {
  const name = useMyName();
  const Shell = mode === "center" ? Dialog : Sheet;
  return (
    <Shell
      open
      onOpenChange={(o) => !o && onClose()}
      title={
        <Link href={`/p/${row.id}`} className="-ml-1.5 flex h-7 w-fit items-center gap-1.5 rounded-sm px-1.5 text-sm font-normal text-ink-3 transition-colors hover:bg-hover hover:text-ink">
          <IconArrowUpRight size={14} /> Open as page
        </Link>
      }
      // Phones: full screen either way, so the row reads like a page.
      className={cx(mode === "center" ? "max-w-3xl" : "sm:inset-y-0! sm:right-0! sm:w-[min(760px,92vw)] sm:rounded-r-none!", "max-sm:h-dvh max-sm:max-h-dvh! max-sm:rounded-none max-sm:border-t-0 max-sm:pt-[max(20px,env(safe-area-inset-top))]")}
    >
      <div className="flex flex-col gap-4">
        <div className="flex items-center gap-2">
          {row.iconEmoji ? <span className="text-3xl leading-none">{row.iconEmoji}</span> : null}
          <TitleInput
            value={row.title}
            readOnly={readOnly}
            onCommit={onTitle}
            aria-label="Row title"
            // A long title ends in an ellipsis; hovering shows all of it.
            title={row.title || undefined}
            className="h-11 w-full min-w-0 truncate bg-transparent text-2xl font-bold text-ink outline-none placeholder:text-ink-4 min-[640px]:text-3xl"
          />
          <RepeatMenu key={row.id} rowId={row.id} />
        </div>
        {/* The database link above the list leads back to the table this peek sits on, so it's dropped here. */}
        <div inert={readOnly || undefined} className="[&_section>a]:hidden">
          <RowProps key={row.id} rowId={row.id} database={{ id: "", title: "" }} props={props} values={row.props} people={people} computed={row.computed} meta={row.meta} />
        </div>
        {name !== null ? <Editor key={row.id} pageId={row.id} userName={name} level={readOnly ? "view" : "edit"} /> : null}
      </div>
    </Shell>
  );
}
