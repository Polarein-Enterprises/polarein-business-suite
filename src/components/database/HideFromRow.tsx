"use client";

/* 7.6 AC-25: "Hide from" in the property editor. Shown to owners and admins only (the server says who); each tick saves at once. */
import { useTranslations } from "next-intl";
import { useEffect, useState, useTransition } from "react";
import { getFieldVisibility, setFieldVisibility } from "@/server/hidden-field-actions";
import type { Audience } from "@/lib/hidden-audience";
import { Row } from "./cell-registry";

const CHOICES = [
  { id: "guest", label: "guest", tip: "guestTip" },
  { id: "member", label: "member", tip: "memberTip" },
] as const satisfies readonly { id: Audience; label: string; tip: string }[];

export function HideFromRow({ propId }: { propId: string }) {
  const [state, setState] = useState<{ hidden: Audience[]; locked: boolean } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, start] = useTransition();
  const t = useTranslations("database.hideFrom");
  useEffect(() => {
    let live = true;
    void getFieldVisibility(propId).then((r) => live && r.ok && r.data.canSet && setState({ hidden: r.data.hiddenFrom, locked: r.data.locked }));
    return () => {
      live = false;
    };
  }, [propId]);
  if (!state) return null;
  const toggle = (a: Audience) =>
    start(async () => {
      setError(null);
      const next = state.hidden.includes(a) ? state.hidden.filter((x) => x !== a) : [...state.hidden, a];
      const r = await setFieldVisibility(propId, next);
      if (r.ok) setState({ ...state, hidden: r.data as Audience[] });
      else setError(r.error);
    });
  return (
    <Row label={t("label")}>
      {() => (
        <div className="flex flex-col gap-1">
          {CHOICES.map((c) => (
            <label key={c.id} title={t(c.tip)} className="flex min-h-11 items-center gap-2 text-sm text-ink sm:min-h-7">
              <input type="checkbox" className="size-4 accent-(--accent)" disabled={pending || state.locked} checked={state.hidden.includes(c.id)} onChange={() => toggle(c.id)} />
              {t(c.label)}
            </label>
          ))}
          {error ? <p className="text-xs text-red-500">{error}</p> : null}
        </div>
      )}
    </Row>
  );
}
