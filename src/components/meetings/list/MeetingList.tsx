"use client";

/*
 * 7.3 A short list of meetings for one place: a teamspace's Meetings section, a page or row's Meetings list and the
 * meeting_list block. Live, Upcoming, then Recent; 10 at a time with Show more. `load` is the place's own query
 * (it only returns what the person may open); with no `initial` it loads on mount.
 */
import { useEffect, useMemo, useState } from "react";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/Button";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import type { Result } from "@/server/meeting-actions";
import type { MeetingListItem } from "@/server/meetings/service";
import { useWords } from "../words";
import { MeetingRow } from "./MeetingRow";
import { splitSections } from "./sections";

export type PlaceMeetings = { items: MeetingListItem[]; nextCursor: string | null; timeZone?: string };

export function MeetingList({ initial, timeZone, load, empty, showContext = false, hideWhenEmpty = false }: { initial?: PlaceMeetings; timeZone: string; load: (cursor?: string) => Promise<Result<PlaceMeetings>>; empty: React.ReactNode; showContext?: boolean; hideWhenEmpty?: boolean }) {
  const t = useTranslations("meetings.list");
  const words = useWords();
  const [page, setPage] = useState<PlaceMeetings | null>(initial ?? null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const now = useMemo(() => new Date(), []);
  useEffect(() => {
    if (initial) return;
    let live = true;
    void load().then((r) => live && (r.ok ? setPage(r.data) : setError(r.error)));
    return () => void (live = false);
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const more = async () => {
    if (!page?.nextCursor || busy) return;
    setBusy(true);
    const r = await load(page.nextCursor);
    setBusy(false);
    if (!r.ok) return setError(r.error);
    setPage({ ...r.data, items: [...page.items, ...r.data.items] });
  };

  if (error && !page) return <p role="alert" className="text-sm text-danger-ink">{error}</p>;
  if (!page)
    return (
      <SkeletonGroup className="flex flex-col gap-1">
        {[60, 44, 52].map((w) => (
          <div key={w} className="flex items-center gap-3 px-2 py-2.5">
            <Skeleton className="h-3.5" w={`${w}%`} />
          </div>
        ))}
      </SkeletonGroup>
    );
  if (!page.items.length) return hideWhenEmpty ? null : <p className="text-base text-ink-3">{empty}</p>;
  const tz = page.timeZone ?? timeZone;
  const s = splitSections(page.items, tz, now, words);
  const planned = [...s.today, ...s.upcoming];
  const past = s.past.flatMap((g) => g.items);
  const group = (label: string, items: MeetingListItem[], i0 = 0) =>
    items.length ? (
      <div key={label} className="flex flex-col">
        <h3 className="px-2 pt-2 pb-0.5 text-xs font-medium text-ink-3">{label}</h3>
        <ul className="flex flex-col">{items.map((m, i) => <MeetingRow key={m.id} m={m} i={i + i0} timeZone={tz} now={now} withDate showContext={showContext} />)}</ul>
      </div>
    ) : null;
  return (
    <div className="flex flex-col">
      {group(t("live"), s.live)}
      {group(t("upcoming"), planned)}
      {group(t("recent"), past)}
      {page.nextCursor ? (
        <div className="flex flex-col items-start gap-1 px-2 pt-3">
          <Button size="sm" variant="secondary" disabled={busy} onClick={() => void more()}>
            {busy ? t("loading") : t("showMore")}
          </Button>
          {error ? <p className="text-sm text-danger-ink">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}
