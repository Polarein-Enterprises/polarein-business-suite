"use client";

/*
 * Present mode: one section at a time, split at the page's top-level headings (the highest heading level used).
 * → ↓ Space PageDown: next · ← ↑ PageUp: back · Home/End · F: full screen · Esc: back to the page.
 */
import { useTranslations } from "next-intl";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";

type Block = { id: string; type: string; html: string };

const CSS = `
  .pbs-present { position: fixed; inset: 0; display: flex; flex-direction: column; background: var(--canvas, #000); color: var(--ink); }
  .pbs-present-stage { flex: 1; overflow-y: auto; padding: 8vh 6vw 4vh; }
  .pbs-present-body { max-width: 960px; margin: 0 auto; font-size: clamp(20px, 1.6vw + 8px, 28px); line-height: 1.5; }
  .pbs-present-body h1 { font-size: 2.2em; line-height: 1.15; font-weight: 600; letter-spacing: -0.02em; margin: 0 0 0.5em; }
  .pbs-present-body h2 { font-size: 1.7em; line-height: 1.2; font-weight: 600; letter-spacing: -0.016em; margin: 0 0 0.5em; }
  .pbs-present-body h3 { font-size: 1.3em; font-weight: 600; margin: 1em 0 0.3em; }
  .pbs-present-body p { margin: 0.35em 0; }
  .pbs-present-body ul, .pbs-present-body ol { padding-left: 1.3em; margin: 0.35em 0; }
  .pbs-present-body ul { list-style: disc; } .pbs-present-body ol { list-style: decimal; }
  .pbs-present-body blockquote { border-left: 2px solid var(--line-strong); padding-left: 0.8em; color: var(--ink-2); margin: 0.5em 0; }
  .pbs-present-body pre { border: 1px solid var(--line); border-radius: 6px; padding: 0.8em; overflow-x: auto; font-size: 0.7em; white-space: pre-wrap; }
  .pbs-present-body code { font-family: ui-monospace, Menlo, monospace; font-size: 0.85em; }
  .pbs-present-body table { border-collapse: collapse; margin: 0.5em 0; font-size: 0.75em; } .pbs-present-body td, .pbs-present-body th { border: 1px solid var(--line-strong); padding: 0.3em 0.6em; text-align: left; }
  .pbs-present-body img, .pbs-present-body video { max-width: 100%; max-height: 70vh; border-radius: 6px; }
  .pbs-present-body a { text-decoration: underline; }
  .pbs-present-body hr { border: 0; border-top: 1px solid var(--line); margin: 1em 0; }
  .pbs-present-title { font-size: 2.6em; line-height: 1.1; font-weight: 600; letter-spacing: -0.022em; margin: 0 0 0.6em; }
  .pbs-present-bar { display: flex; align-items: center; gap: 16px; padding: 12px 24px; font-size: 13px; color: var(--ink-3); }
`;

const headingLevel = (b: Block) => (b.type === "heading" ? Number(b.html.match(/<h([1-6])/)?.[1] ?? 0) : 0);

export function Present({ page, blocks }: { page: { id: string; title: string; iconEmoji: string | null }; blocks: Block[] }) {
  const t = useTranslations("page.present");
  const router = useRouter();
  const sections = useMemo(() => {
    const levels = blocks.map(headingLevel).filter(Boolean);
    const top = levels.length ? Math.min(...levels) : 0;
    const out: Block[][] = [[]];
    for (const b of blocks) {
      if (top && headingLevel(b) === top && out[out.length - 1].length) out.push([]);
      out[out.length - 1].push(b);
    }
    return out;
  }, [blocks]);
  const [i, setI] = useState(0);
  const last = sections.length - 1;

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && !e.altKey && e.key.toLowerCase() === "a") {
        // Read-only: select the slide's text (not the toolbar) so it can be copied.
        const body = document.querySelector(".pbs-present-body");
        if (body) (e.preventDefault(), window.getSelection()?.selectAllChildren(body));
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (["ArrowRight", "ArrowDown", "PageDown", " "].includes(e.key)) setI((n) => Math.min(last, n + 1));
      else if (["ArrowLeft", "ArrowUp", "PageUp"].includes(e.key)) setI((n) => Math.max(0, n - 1));
      else if (e.key === "Home") setI(0);
      else if (e.key === "End") setI(last);
      else if (e.key === "f" || e.key === "F") void (document.fullscreenElement ? document.exitFullscreen() : document.documentElement.requestFullscreen()).catch(() => {});
      else if (e.key === "Escape" && !document.fullscreenElement) router.push(`/p/${page.id}`);
      else return;
      e.preventDefault();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [last, page.id, router]);

  useEffect(() => { document.querySelector(".pbs-present-stage")?.scrollTo(0, 0); }, [i]);

  const section = sections[i] ?? [];
  return (
    <main className="pbs-present" aria-roledescription={t("role")}>
      <style>{CSS}</style>
      <div className="pbs-present-stage">
        <article key={i} className="pbs-present-body enter" aria-label={t("section", { number: String(i + 1), total: String(sections.length) })}>
          {i === 0 ? (
            <h1 className="pbs-present-title">
              {page.iconEmoji ? `${page.iconEmoji} ` : ""}
              {page.title}
            </h1>
          ) : null}
          {section.map((b) => (
            <div key={b.id} dangerouslySetInnerHTML={{ __html: b.html }} />
          ))}
          {!blocks.length ? <p className="text-ink-3">{t("empty")}</p> : null}
        </article>
      </div>
      <div className="pbs-present-bar">
        <Link href={`/p/${page.id}`} className="rounded-sm px-2 py-1 transition-colors hover:bg-hover hover:text-ink">
          {t("exit")}
        </Link>
        <span className="max-[640px]:hidden">{t("keys")}</span>
        <span className="ml-auto flex items-center gap-1">
          <button type="button" aria-label={t("previous")} disabled={i === 0} onClick={() => setI(i - 1)} className="rounded-sm px-2 py-1 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent">
            ←
          </button>
          <span className="num px-1" aria-live="polite">
            {i + 1} / {sections.length}
          </span>
          <button type="button" aria-label={t("next")} disabled={i === last} onClick={() => setI(i + 1)} className="rounded-sm px-2 py-1 transition-colors hover:bg-hover hover:text-ink disabled:opacity-40 disabled:hover:bg-transparent">
            →
          </button>
          <button type="button" onClick={() => void document.documentElement.requestFullscreen().catch(() => {})} className="rounded-sm px-2 py-1 transition-colors hover:bg-hover hover:text-ink">
            {t("fullScreen")}
          </button>
        </span>
      </div>
    </main>
  );
}
