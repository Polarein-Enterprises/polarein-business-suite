"use client";

/*
 * Breadcrumb block (4A): the path to this page (home, ancestors, the page), as in the page header. Read
 * when the block mounts; the page it sits on comes from HostPageContext (Editor.tsx).
 */
import { createReactBlockSpec } from "@blocknote/react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Fragment, useContext, useEffect, useState } from "react";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { getPageCrumbs } from "@/server/editor-actions";
import { HostPageContext } from "../components/ComponentBlock";

type Crumbs = Awaited<ReturnType<typeof getPageCrumbs>>;

function BreadcrumbView() {
  const t = useTranslations("editor.breadcrumb");
  const pageId = useContext(HostPageContext);
  const [path, setPath] = useState<Crumbs | null>(null);
  useEffect(() => {
    if (!pageId) return;
    let live = true;
    getPageCrumbs(pageId).then((p) => live && setPath(p), () => {});
    return () => {
      live = false;
    };
  }, [pageId]);
  if (!path) return <nav aria-label={t("label")} className="pbs-breadcrumb" contentEditable={false}>…</nav>;
  const sep = <span className="text-ink-3">/</span>;
  return (
    <nav aria-label={t("label")} className="pbs-breadcrumb" contentEditable={false}>
      {path.home.name ? (
        <Link href={path.home.href}>
          <TeamspaceIcon emoji={path.home.iconEmoji} url={path.home.iconUrl} size={14} />
          {path.home.name}
        </Link>
      ) : null}
      {path.crumbs.map((c, i) => (
        <Fragment key={c.id}>
          {i || path.home.name ? sep : null}
          <Link href={`/p/${c.id}`}>
            {c.iconEmoji ? `${c.iconEmoji} ` : ""}
            {c.title || t("untitled")}
          </Link>
        </Fragment>
      ))}
      {sep}
      <span aria-current="page">{path.title || t("untitled")}</span>
    </nav>
  );
}

export const breadcrumbBlock = createReactBlockSpec(
  { type: "breadcrumb", propSchema: {}, content: "none" },
  { render: () => <BreadcrumbView />, toExternalHTML: () => <span /> },
);
