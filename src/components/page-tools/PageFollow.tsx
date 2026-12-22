"use client";

/*
 * 7.7 SN-8: the follow bell in the page header (Following / Not following / Mute) and "Request review" (up to 10 people).
 * Server: src/server/follow-actions.ts. Clients get nothing (getFollowState.canFollow is false). People come from the Send dialog's list.
 */
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input } from "@/components/ui/Input";
import { Popover } from "@/components/ui/Popover";
import { Segmented } from "@/components/ui/Segmented";
import { IconBell, IconClose } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { getFollowState, requestReview, setFollow } from "@/server/follow-actions";
import { getSendContext } from "@/server/send-actions";

type Mode = "following" | "not_following" | "muted";
type Person = { id: string; name: string; email: string };
const MAX = 10;
const msg = (e: unknown, fallback: string) => (e instanceof Error && e.message ? e.message : fallback);

export function PageFollow({ pageId, notify }: { pageId: string; notify: (text: string) => void }) {
  const t = useTranslations("page.follow");
  const [mode, setMode] = useState<Mode | null | undefined>(undefined); // undefined: loading; hidden for clients
  const [can, setCan] = useState(false);
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();

  useEffect(() => {
    let live = true;
    getFollowState(pageId).then((s) => live && (setCan(s.canFollow), setMode(s.mode)), () => {});
    return () => void (live = false);
  }, [pageId]);
  if (!can) return null;

  const pick = (m: Mode) =>
    start(async () => {
      const before = mode;
      setMode(m);
      try {
        await setFollow(pageId, m);
      } catch (e) {
        setMode(before);
        notify(msg(e, t("failed")));
      }
    });
  const on = mode === "following";
  return (
    <>
      <Popover
        open={open}
        onOpenChange={setOpen}
        align="end"
        className="flex w-72 flex-col gap-3 p-3"
        trigger={
          <IconButton
            label={on ? t("followingPage") : mode === "muted" ? t("muted") : t("followPage")}
            aria-pressed={on}
            icon={<IconBell size={16} />}
            className={cx(on ? "text-ink" : "text-ink-3", mode === "muted" && "opacity-50", "max-sm:size-11")}
          />
        }
      >
        <Segmented<Mode>
          label={t("follow")}
          fill
          value={mode ?? "not_following"}
          onChange={pick}
          options={[
            { value: "following", label: t("follow"), title: t("followHint") },
            { value: "not_following", label: t("off"), title: t("offHint") },
            { value: "muted", label: t("mute"), title: t("muteHint") },
          ]}
        />
        <Button variant="ghost" disabled={pending} className="justify-start max-sm:h-11" onClick={() => (setOpen(false), setAsking(true))}>
          {t("requestReview")}
        </Button>
      </Popover>
      {asking ? <ReviewDialog pageId={pageId} onClose={() => setAsking(false)} notify={notify} /> : null}
    </>
  );
}

function ReviewDialog({ pageId, onClose, notify }: { pageId: string; onClose: () => void; notify: (text: string) => void }) {
  const t = useTranslations("page.follow");
  const [people, setPeople] = useState<Person[]>([]);
  const [chosen, setChosen] = useState<Person[]>([]);
  const [q, setQ] = useState("");
  const [error, setError] = useState("");
  const [pending, start] = useTransition();
  useEffect(() => {
    let live = true;
    getSendContext({ pageId }).then((r) => live && (r.ok ? setPeople(r.data.people) : setError(r.error)), () => live && setError(t("peopleFailed")));
    return () => void (live = false);
  }, [pageId]);
  const needle = q.trim().toLowerCase();
  const options = needle ? people.filter((p) => !chosen.some((c) => c.id === p.id) && `${p.name} ${p.email}`.toLowerCase().includes(needle)).slice(0, 6) : [];
  const send = () =>
    start(async () => {
      try {
        const r = await requestReview(pageId, chosen.map((p) => p.id));
        notify(t("asked", { count: r.requested.length }));
        onClose();
      } catch (e) {
        setError(msg(e, t("failed")));
      }
    });
  return (
    <Dialog
      open
      onOpenChange={(o) => !o && onClose()}
      title={t("requestReview")}
      footer={
        <>
          <Button variant="ghost" className="max-sm:h-11" onClick={onClose}>
            {t("cancel")}
          </Button>
          <Button variant="primary" className="max-sm:h-11" disabled={pending || !chosen.length} onClick={send}>
            {t("ask")}
          </Button>
        </>
      }
    >
      <div className="flex flex-col gap-2">
        {chosen.length ? (
          <ul className="flex flex-wrap gap-1.5">
            {chosen.map((p) => (
              <li key={p.id} className="inline-flex h-7 items-center gap-1 rounded-full bg-active pl-2.5 pr-1 text-sm">
                {p.name}
                <button type="button" aria-label={t("remove", { name: p.name })} onClick={() => setChosen(chosen.filter((c) => c.id !== p.id))} className="grid size-5 place-items-center rounded-full text-ink-3 hover:text-ink max-sm:size-8">
                  <IconClose size={12} />
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {chosen.length < MAX ? <Input value={q} onChange={(e) => setQ(e.target.value)} placeholder={t("nameOrEmail")} aria-label={t("findPerson")} autoFocus className="max-sm:h-11" /> : <p className="text-sm text-ink-3">{t("upTo", { max: String(MAX) })}</p>}
        {options.length ? (
          <ul role="listbox" aria-label={t("people")} className="flex flex-col">
            {options.map((p) => (
              <li key={p.id}>
                <button type="button" role="option" aria-selected={false} onClick={() => (setChosen([...chosen, p]), setQ(""))} className="flex min-h-9 w-full flex-col items-start rounded-sm px-2 py-1 text-left text-sm hover:bg-hover max-sm:min-h-11">
                  <span>{p.name}</span>
                  <span className="text-xs text-ink-3">{p.email}</span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
      </div>
    </Dialog>
  );
}
