"use client";

import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import dynamic from "next/dynamic";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Popover as RP } from "radix-ui";
import { Fragment, useEffect, useRef, useState, useTransition } from "react";
import { restorePage, setFavorite, updatePageMeta } from "@/server/actions";
import { RowMenu } from "@/components/shell/PageTree";
import { Button, IconButton } from "@/components/ui/Button";
import { IconStar, IconStarFilled } from "@/components/ui/icons";

const Editor = dynamic(() => import("./Editor"), { ssr: false, loading: () => <div className="h-40" /> });

type Crumb = { id: string; title: string; iconEmoji: string | null };
const EMOJIS = "📄 📝 📌 📎 📁 🗂️ 📊 📈 📅 ✅ ☑️ 🎯 🚀 💡 🔥 ⭐ 🏢 👥 🤝 💬 📞 🧾 💰 🛠️ ⚙️ 🔒 🧪 🎨 🖼️ 🧭 🏭 📦 🚚 🗓️ 📣 👋".split(" ");

function Crumbs({ home, crumbs, title }: { home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string }; crumbs: Crumb[]; title: string }) {
  const sep = <span className="text-ink-3">/</span>;
  return (
    <nav aria-label="Breadcrumb" className="flex min-w-0 flex-wrap items-center gap-1.5 text-sm text-ink-2">
      <Link href={home.href} className="hover:text-ink">
        <TeamspaceIcon emoji={home.iconEmoji} url={home.iconUrl} size={14} className="mr-1 align-[-2px]" />
        {home.name}
      </Link>
      {crumbs.map((c) => (
        <Fragment key={c.id}>
          {sep}
          <Link href={`/p/${c.id}`} className="max-w-48 truncate hover:text-ink">
            {c.iconEmoji ? `${c.iconEmoji} ` : ""}
            {c.title || "Untitled"}
          </Link>
        </Fragment>
      ))}
      {sep}
      <span aria-current="page" className="max-w-48 truncate text-ink">
        {title || "Untitled"}
      </span>
    </nav>
  );
}

function IconPicker({ value, onChange }: { value: string | null; onChange: (v: string | null) => void }) {
  const [open, setOpen] = useState(false);
  const pick = (v: string | null) => {
    onChange(v);
    setOpen(false);
  };
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger asChild>
        {value ? (
          <button type="button" aria-label="Change icon" className="w-fit text-[44px] leading-none">
            {value}
          </button>
        ) : (
          <Button variant="ghost" size="sm" className="-ml-2.5 w-fit">
            Add icon
          </Button>
        )}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={6} className="z-50 w-72 rounded-md border border-line bg-canvas p-2">
          <div className="grid grid-cols-8 gap-1">
            {EMOJIS.map((e) => (
              <button key={e} type="button" onClick={() => pick(e)} className="grid size-8 place-items-center rounded-xs text-lg hover:outline hover:outline-1 hover:outline-line-strong">
                {e}
              </button>
            ))}
          </div>
          {value ? (
            <Button variant="ghost" size="sm" className="mt-2 w-full" onClick={() => pick(null)}>
              Remove icon
            </Button>
          ) : null}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

export function PageView({
  page,
  home,
  crumbs,
  isFavorite,
  userName,
}: {
  page: { id: string; title: string; iconEmoji: string | null; inTrash: boolean };
  home: { name: string; iconEmoji: string | null; iconUrl?: string | null; href: string };
  crumbs: Crumb[];
  isFavorite: boolean;
  userName: string;
}) {
  const router = useRouter();
  const [title, setTitle] = useState(page.title);
  const [icon, setIcon] = useState(page.iconEmoji);
  const [fav, setFav] = useState(isFavorite);
  const [, start] = useTransition();
  const titleRef = useRef<HTMLTextAreaElement>(null);
  const saveTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Grow the title box with its text.
  useEffect(() => {
    const el = titleRef.current;
    if (el) {
      el.style.height = "auto";
      el.style.height = `${el.scrollHeight}px`;
    }
  }, [title]);

  const saveTitle = (v: string) => {
    setTitle(v);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => start(async () => void (await updatePageMeta(page.id, { title: v }))), 500);
  };

  if (page.inTrash)
    return (
      <div className="mx-auto flex max-w-[720px] flex-col gap-4">
        <h1 className="text-2xl font-semibold">{page.title || "Untitled"}</h1>
        <p className="text-base text-ink-2">This page is in Trash.</p>
        <Button variant="primary" className="w-fit" onClick={() => start(async () => void (await restorePage(page.id), router.refresh()))}>
          Restore
        </Button>
      </div>
    );

  return (
    <article className="mx-auto flex max-w-[720px] flex-col gap-6">
      <div className="flex items-center gap-2">
        <Crumbs home={home} crumbs={crumbs} title={title} />
        <span className="ml-auto flex items-center">
          <IconButton
            label={fav ? "Remove from Favorites" : "Add to Favorites"}
            icon={fav ? <IconStarFilled size={16} /> : <IconStar size={16} />}
            onClick={() => {
              setFav(!fav);
              start(async () => void (await setFavorite(page.id, !fav)));
            }}
          />
          <RowMenu node={{ id: page.id, title }} />
        </span>
      </div>
      <header className="flex flex-col gap-3 pt-4">
        <IconPicker
          value={icon}
          onChange={(v) => {
            setIcon(v);
            start(async () => void (await updatePageMeta(page.id, { iconEmoji: v })));
          }}
        />
        <textarea
          ref={titleRef}
          rows={1}
          value={title}
          maxLength={500}
          onChange={(e) => saveTitle(e.target.value)}
          onKeyDown={(e) => {
            if (e.key === "Enter") {
              e.preventDefault();
              document.querySelector<HTMLElement>(".bn-editor")?.focus();
            }
          }}
          placeholder="Untitled"
          autoFocus={!page.title}
          aria-label="Page title"
          className="w-full resize-none overflow-hidden bg-transparent text-[32px] leading-tight font-semibold tracking-[-0.01em] text-ink outline-none placeholder:text-ink-3"
        />
      </header>
      <Editor pageId={page.id} userName={userName} />
    </article>
  );
}
