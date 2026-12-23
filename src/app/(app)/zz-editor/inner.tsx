"use client";
// TEMPORARY (pass C check). Never commit.
import * as Y from "yjs";
import { useMemo } from "react";
import { CollabEditor } from "@/components/page/Editor";
import { DirectoryContext } from "@/components/editor/blocks";

const dir = { me: { id: "zz", name: "ZZ" }, people: [], pages: [] } as never;
const keep = (e: unknown) => void ((window as unknown as { zz: unknown }).zz = e);
const noop = () => {};
export default function Inner() {
  const doc = useMemo(() => new Y.Doc(), []);
  const ro = typeof location !== "undefined" && location.search.includes("ro");
  return (
    <DirectoryContext.Provider value={dir}>
      <article className="mx-auto w-full max-w-[720px]">
        <h1 className="text-page-title">ZZ editor check</h1>
        <div data-page-body className="pbs-editor relative flex flex-col gap-2">
          <CollabEditor doc={doc} provider={{ awareness: undefined } as never} dir={dir} userName="ZZ" pageId="zz" readOnly={ro} level="edit" commentsOnly={false} description={false} commentsOpen={false} onCloseComments={noop} target={null} onClearTarget={noop} onEditor={keep} />
        </div>
      </article>
    </DirectoryContext.Provider>
  );
}
