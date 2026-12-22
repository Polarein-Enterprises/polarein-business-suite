"use client";

/*
 * The body of a public link page (/s/[token]): the server's HTML per top-level block, and the comments marked "For client"
 * read-only (Aman 22 Dec). A public link is view only: visitors get no comment form.
 */
import { useTranslations } from "next-intl";
import { formatDateTime } from "@/lib/format";
import { useUserLocale } from "@/i18n/user-locale";
import type { PublicPage } from "@/server/public-share";

type Thread = PublicPage["threads"][number];

const CSS = `
  .pbs-public-body { font-size: 15px; line-height: 1.6; color: var(--ink); }
  .pbs-public-body h1 { font-size: 24px; font-weight: 600; margin: 24px 0 4px; }
  .pbs-public-body h2 { font-size: 20px; font-weight: 600; margin: 20px 0 4px; }
  .pbs-public-body h3 { font-size: 17px; font-weight: 600; margin: 16px 0 2px; }
  .pbs-public-body p { margin: 2px 0; min-height: 1em; }
  .pbs-public-body ul, .pbs-public-body ol { padding-left: 24px; margin: 2px 0; }
  .pbs-public-body ul { list-style: disc; } .pbs-public-body ol { list-style: decimal; }
  .pbs-public-body blockquote { border-left: 2px solid var(--line-strong); padding-left: 12px; color: var(--ink-2); margin: 6px 0; }
  .pbs-public-body pre { border: 1px solid var(--line); background: var(--surface); border-radius: 8px; padding: 12px; overflow-x: auto; font-size: 13px; white-space: pre-wrap; }
  .pbs-public-body code { font-family: ui-monospace, Menlo, monospace; font-size: 0.9em; }
  .pbs-public-body table { border-collapse: collapse; margin: 6px 0; } .pbs-public-body td, .pbs-public-body th { border: 1px solid var(--line-strong); padding: 4px 8px; text-align: left; }
  .pbs-public-body img { max-width: 100%; border-radius: 4px; } .pbs-public-body a[href] { text-decoration: underline; }
  .pbs-public-body a[data-unshared] { color: var(--ink-2); }
  .pbs-public-body hr { border: 0; border-top: 1px solid var(--line); margin: 12px 0; }
  .pbs-public-body figure[data-pbs-video] { margin: 8px 0; display: flex; flex-direction: column; gap: 6px; }
  .pbs-public-body figure[data-pbs-video] a { position: relative; display: block; aspect-ratio: 16 / 9; overflow: hidden; background: #000; border: 1px solid var(--line); border-radius: 6px; text-decoration: none; }
  .pbs-public-body figure[data-pbs-video] img { width: 100%; height: 100%; object-fit: cover; border-radius: 0; }
  .pbs-public-body [data-pbs-video-play] { position: absolute; left: 50%; top: 50%; translate: -50% -50%; display: grid; place-items: center; width: 56px; height: 56px; padding-left: 3px; font-size: 20px; color: #fff; background: rgb(0 0 0 / 0.6); border: 1px solid rgb(255 255 255 / 0.5); border-radius: 50%; }
  .pbs-public-body figure[data-pbs-video] figcaption { font-size: 13px; color: var(--ink-2); }
  .pbs-public-body [data-pbs-component] { border: 1px solid var(--line); border-radius: 6px; padding: 12px 16px; margin: 6px 0; color: var(--ink-3); font-size: 13px; }
`;

function ThreadView({ thread }: { thread: Thread }) {
  const t = useTranslations("public.page");
  const loc = useUserLocale();
  return (
    <div className="flex flex-col gap-2 border-l-2 border-line pl-3">
      {thread.quote ? <p className="truncate text-sm text-ink-3">{t("on", { quote: thread.quote })}</p> : null}
      {thread.comments.map((c) => (
        <div key={c.id} className="flex flex-col">
          <p className="text-sm">
            <span className="font-medium text-ink">{c.author}</span>{" "}
            <span className="num text-ink-3" suppressHydrationWarning>{formatDateTime(c.at, loc, new Intl.DateTimeFormat().resolvedOptions())}</span>
          </p>
          <p className="whitespace-pre-wrap text-base text-ink-2">{c.text}</p>
        </div>
      ))}
    </div>
  );
}

export function PublicBody({ blocks, threads }: { blocks: PublicPage["blocks"]; threads: Thread[] }) {
  const tp = useTranslations("public.page");
  const blockIds = new Set(blocks.map((b) => b.id));
  const pageThreads = threads.filter((t) => !t.blockId || !blockIds.has(t.blockId));
  return (
    <>
      <style>{CSS}</style>
      <div className="pbs-public-body flex flex-col">
        {blocks.map((b) => {
          const own = threads.filter((t) => t.blockId === b.id);
          return (
            // id: links sent for one block (/s/<token>#<block id>) scroll to it, and :target outlines it.
            <div key={b.id} id={b.id} data-block-id={b.id} className="group/block relative scroll-mt-24 rounded-xs target:outline-2 target:outline-offset-4 target:outline-(--accent-mark)">
              <div dangerouslySetInnerHTML={{ __html: b.html }} />
              {own.length ? (
                <div className="my-2 flex flex-col gap-3 rounded-md border border-line bg-surface p-3">
                  {own.map((t) => (
                    <ThreadView key={t.id} thread={t} />
                  ))}
                </div>
              ) : null}
            </div>
          );
        })}
      </div>
      {pageThreads.length ? (
        <section aria-label={tp("comments")} className="flex flex-col gap-4 border-t border-line pt-6">
          <h2 className="text-md font-semibold">{tp("comments")}</h2>
          {pageThreads.map((t) => (
            <ThreadView key={t.id} thread={t.quote || t.onPage ? t : { ...t, quote: tp("textInPage") }} />
          ))}
        </section>
      ) : null}
    </>
  );
}
