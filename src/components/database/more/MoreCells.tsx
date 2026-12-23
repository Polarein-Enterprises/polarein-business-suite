"use client";

/*
 * Cells of the "more" column types (src/lib/props/more.ts): display and editor in one component per type, reached
 * from cells.tsx's Cell through MoreCell. Present mode needs nothing here: its cell wrapper blocks every click.
 * Types stamped with the person writing them (verification, approval, signature, vote) send the whole value; the server
 * overwrites who and when and checks the rules (server/more-types.ts).
 */
import { useUserLocale } from "@/i18n/user-locale";
import { useTranslations } from "next-intl";
import { Popover as RP } from "radix-ui";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { COLOR_VAR, formatTimestamp, TAG_BG, TAG_INK, type AnyProp, type AnyRow } from "@/lib/props/registry";
import {
  approvalConfig, approvalState, barcodeConfig, code39Bars, currencyConfig, currencyParts, formatCurrency, formatTime, historyOfRow, isTime, inkOn, mapsUrl, parseCurrency, placeText,
  progressConfig, progressOf, ratingConfig, slaConfig, slaElapsed, slaState, STATE_OPTIONS, verificationConfig, verifyExpiry, verifyState, cleanHex, cleanIcon, type MoreType,
} from "@/lib/props/more";
import { CURRENCIES } from "@/lib/number-format";
import { qrMatrix } from "@/lib/qr";
import { uploadFile } from "@/lib/upload-client";
import { whoAmI } from "@/server/more-actions";
import { IconArrowUpRight, IconLink } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { useAtMention } from "@/components/ui/AtMention";
import { notifyTextMentions } from "@/server/mention-actions";
import type { Person } from "../cells";
import { useErrorText } from "@/components/ui/useErrorText";

type Props = { prop: AnyProp; value: unknown; label: string; onChange: (v: unknown) => void; row?: AnyRow; people: Person[] };

const inputClass = "h-9 w-full min-w-0 bg-transparent px-2 text-ink-2 outline-none placeholder:text-ink-4 focus:rounded-sm focus:bg-overlay focus:text-ink focus:shadow-md focus:outline-1 focus:-outline-offset-1 focus:outline-(--accent-mark)";
const smallInput = "h-8 w-full min-w-0 rounded-sm border border-line-input bg-field px-2 text-base text-ink outline-none focus-visible:outline-2 focus-visible:outline-(--accent-mark)";
const btn = "inline-flex h-8 items-center justify-center gap-1.5 rounded-sm px-3 text-sm font-medium transition-colors outline-none focus-visible:outline-2 focus-visible:outline-(--accent-mark) disabled:opacity-45";
const btnSoft = cx(btn, "bg-hover text-ink-2 hover:bg-active hover:text-ink");
const btnPrimary = cx(btn, "bg-accent text-accent-ink hover:opacity-90");

/* ---------- who is acting ---------- */

let mePromise: Promise<{ id: string; name: string }> | null = null;
export function useMe() {
  const [me, setMe] = useState<{ id: string; name: string } | null>(null);
  useEffect(() => {
    let live = true;
    void (mePromise ??= whoAmI()).then((m) => live && setMe(m));
    return () => {
      live = false;
    };
  }, []);
  return me;
}
const nameOf = (people: Person[], id?: string | null) => (id ? (people.find((p) => p.id === id)?.name ?? "") : "");
const dayOf = (iso: string, zone?: string) => formatTimestamp(iso, {}, zone);

/* ---------- small pieces ---------- */

function Pop({ label, display, children, width = "w-72", disabled }: { label: string; display: ReactNode; children: (close: () => void) => ReactNode; width?: string; disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  return (
    <RP.Root open={open} onOpenChange={setOpen}>
      <RP.Trigger
        aria-label={label}
        disabled={disabled}
        className="flex h-9 w-full min-w-0 items-center gap-1 overflow-hidden px-2 text-left outline-none focus-visible:outline-1 focus-visible:-outline-offset-1 focus-visible:outline-(--accent-mark) data-[state=open]:rounded-sm data-[state=open]:outline-1 data-[state=open]:-outline-offset-1 data-[state=open]:outline-(--accent-mark)"
      >
        {display}
      </RP.Trigger>
      <RP.Portal>
        <RP.Content align="start" sideOffset={2} collisionPadding={12} className={cx("pop-in z-50 flex max-w-[calc(100vw-24px)] flex-col gap-2 rounded-md bg-overlay p-3 text-base shadow-lg", width)}>
          {children(() => setOpen(false))}
        </RP.Content>
      </RP.Portal>
    </RP.Root>
  );
}

function Chip({ color, children }: { color: keyof typeof TAG_BG; children: ReactNode }) {
  return (
    <span className="inline-flex h-5 max-w-full shrink-0 items-center rounded-xs px-1.5 text-sm font-medium" style={{ background: TAG_BG[color], color: TAG_INK[color] }}>
      <span className="truncate">{children}</span>
    </span>
  );
}
const StateChip = ({ type, id }: { type: "verification" | "approval" | "sla"; id: string }) => {
  const o = STATE_OPTIONS[type]!.find((x) => x.id === id)!;
  const t = useTranslations("database.moreState");
  return <Chip color={o.color}>{t(`${type}.${o.id}`)}</Chip>;
};

/** Text input that keeps a draft and saves on blur or Enter; Escape puts the saved value back. */
function Draft({ value, onCommit, onDone, ...rest }: { value: string; onCommit: (v: string) => boolean | void; onDone?: () => void } & Omit<React.InputHTMLAttributes<HTMLInputElement>, "value" | "onChange">) {
  const ref = useRef<HTMLInputElement>(null);
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (document.activeElement !== ref.current) setDraft(value);
  }, [value]);
  return (
    <input
      ref={ref}
      value={draft}
      onChange={(e) => setDraft(e.target.value)}
      onBlur={() => {
        if (draft !== value && onCommit(draft) === false) setDraft(value);
        onDone?.();
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") ref.current?.blur();
        if (e.key === "Escape") {
          setDraft(value);
          requestAnimationFrame(() => ref.current?.blur());
        }
      }}
      className={inputClass}
      {...rest}
    />
  );
}

/* ---------- rating ---------- */

const GLYPH = {
  star: "M10 2.8l2.2 4.6 5 .7-3.6 3.5.9 5-4.5-2.4-4.5 2.4.9-5L2.8 8.1l5-.7L10 2.8z",
  heart: "M10 16.5S3 12.4 3 7.6A3.6 3.6 0 0 1 10 6a3.6 3.6 0 0 1 7 1.6c0 4.8-7 8.9-7 8.9z",
  flag: "M5 17.2V3.2h9.2l-1.8 3.4 1.8 3.4H5",
} as const;
const GLYPH_COLOR = { star: "var(--tag-amber)", heart: "var(--tag-red)", flag: "var(--tag-blue)" } as const;
function Glyph({ kind, on, size = 16 }: { kind: keyof typeof GLYPH; on: boolean; size?: number }) {
  return (
    <svg aria-hidden width={size} height={size} viewBox="0 0 20 20" fill={on ? GLYPH_COLOR[kind] : "none"} stroke={on ? GLYPH_COLOR[kind] : "var(--ink-4)"} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round">
      <path d={GLYPH[kind]} />
    </svg>
  );
}
function RatingCell({ prop, value, label, onChange }: Props) {
  const t = useTranslations("database.more");
  const { max, icon } = ratingConfig(prop.config);
  const n = typeof value === "number" ? value : 0;
  const [hover, setHover] = useState(0);
  return (
    <span role="group" aria-label={label} onMouseLeave={() => setHover(0)} className="flex h-9 items-center gap-0.5 px-2">
      {Array.from({ length: max }, (_, i) => (
        <button
          key={i}
          type="button"
          aria-label={t("rating", { n: i + 1, max })}
          aria-pressed={n === i + 1}
          onMouseEnter={() => setHover(i + 1)}
          onClick={() => onChange(n === i + 1 ? null : i + 1)}
          className="grid size-5 shrink-0 place-items-center rounded-xs outline-none focus-visible:outline-2 focus-visible:outline-(--accent-mark)"
        >
          <Glyph kind={icon} on={i < (hover || n)} size={max > 5 ? 14 : 16} />
        </button>
      ))}
    </span>
  );
}

/* ---------- progress ---------- */

export function ProgressDisplay({ value, display, color = "blue" }: { value: number; display: "bar" | "ring"; color?: keyof typeof COLOR_VAR }) {
  const stroke = COLOR_VAR[color];
  return (
    <span className="flex w-full min-w-0 items-center gap-2">
      <span className="num w-9 shrink-0 text-right">{value}%</span>
      {display === "bar" ? (
        <span role="progressbar" aria-valuenow={value} aria-valuemin={0} aria-valuemax={100} className="h-1.5 min-w-6 flex-1 overflow-hidden rounded-full bg-line">
          <span className="block h-full rounded-full" style={{ width: `${value}%`, background: value >= 100 ? COLOR_VAR.green : stroke }} />
        </span>
      ) : (
        <svg aria-hidden width="18" height="18" viewBox="0 0 16 16" className="shrink-0 -rotate-90">
          <circle cx="8" cy="8" r="6" fill="none" stroke="var(--line)" strokeWidth="2" />
          <circle cx="8" cy="8" r="6" fill="none" stroke={value >= 100 ? COLOR_VAR.green : stroke} strokeWidth="2" strokeDasharray={`${(value / 100) * 37.7} 37.7`} strokeLinecap="round" />
        </svg>
      )}
    </span>
  );
}
function ProgressCell({ prop, value, label, onChange, row }: Props) {
  const t = useTranslations("database.more");
  const cfg = progressConfig(prop.config);
  const v = row ? progressOf(row, prop.id, cfg) : typeof value === "number" ? value : null;
  const shown = v === null ? <span className="text-ink-4">{cfg.source ? "—" : ""}</span> : <ProgressDisplay value={v} display={cfg.display} />;
  if (cfg.source) return <span title={t("progressFrom")} aria-label={label} className="flex h-9 items-center px-2">{shown}</span>;
  return (
    <Pop label={label} display={shown} width="w-64">
      {(close) => (
        <>
          <input type="range" min={0} max={100} step={5} value={v ?? 0} aria-label={t("progress")} onChange={(e) => onChange(Number(e.target.value))} className="w-full accent-(--accent)" />
          <div className="flex items-center gap-2">
            <input type="number" min={0} max={100} aria-label={t("percent")} value={v ?? ""} placeholder="0" onChange={(e) => onChange(e.target.value === "" ? null : Math.max(0, Math.min(100, Number(e.target.value))))} className={cx(smallInput, "num")} />
            <span className="text-ink-3">%</span>
            <button type="button" className={btnSoft} onClick={() => (onChange(null), close())}>{t("clear")}</button>
          </div>
        </>
      )}
    </Pop>
  );
}

/* ---------- currency ---------- */

function CurrencyCell({ prop, value, label, onChange }: Props) {
  const t = useTranslations("database.more");
  const cfg = currencyConfig(prop.config);
  const parts = currencyParts(cfg, value);
  const [edit, setEdit] = useState(false);
  const save = (amount: number | null, code = parts?.code ?? cfg.code) => onChange(amount === null ? null : cfg.perCell ? { a: amount, c: code } : amount);
  return (
    <span className="flex items-center">
      {edit ? (
        <Draft
          autoFocus
          aria-label={label}
          inputMode="decimal"
          className={cx(inputClass, "num text-right")}
          value={parts ? String(parts.amount) : ""}
          onFocus={(e) => e.currentTarget.select()}
          onCommit={(s) => {
            if (!s.trim()) return void save(null);
            const x = parseCurrency(cfg, s);
            if (!x) return false;
            save(x.amount, cfg.perCell ? x.code : undefined);
          }}
          onDone={() => setEdit(false)}
        />
      ) : (
        <button type="button" aria-label={label} onClick={() => setEdit(true)} onFocus={() => setEdit(true)} className={cx(inputClass, "num flex items-center justify-end text-right")}>
          {parts ? <span className="truncate">{formatCurrency(cfg, parts.amount, parts.code)}</span> : null}
        </button>
      )}
      {cfg.perCell ? (
        <select aria-label={t("currencyOf", { label })} value={parts?.code ?? cfg.code} onChange={(e) => save(parts?.amount ?? null, e.target.value)} disabled={!parts} className="mr-1 h-6 w-16 shrink-0 rounded-xs bg-transparent text-xs text-ink-3 outline-none hover:bg-hover disabled:opacity-0">
          {[...new Set([cfg.code, ...(parts ? [parts.code] : []), ...CURRENCIES])].map((c) => (
            <option key={c} value={c}>
              {c}
            </option>
          ))}
        </select>
      ) : null}
    </span>
  );
}

/* ---------- time ---------- */

function TimeCell({ prop, value, label, onChange }: Props) {
  const [edit, setEdit] = useState(false);
  const v = isTime(value) ? value : "";
  if (edit)
    return (
      <input
        autoFocus
        type="time"
        aria-label={label}
        defaultValue={v}
        onBlur={(e) => (onChange(e.target.value || null), setEdit(false))}
        onKeyDown={(e) => (e.key === "Enter" ? e.currentTarget.blur() : e.key === "Escape" && setEdit(false))}
        className={cx(inputClass, "num")}
      />
    );
  return (
    <button type="button" aria-label={label} onClick={() => setEdit(true)} onFocus={() => setEdit(true)} className={cx(inputClass, "num flex items-center")}>
      {formatTime(v, prop.config?.time?.hour12 ?? true)}
    </button>
  );
}

/* ---------- place ---------- */

function PlaceCell({ value, label, onChange }: Props) {
  const t = useTranslations("database.more");
  const v = (value && typeof value === "object" ? value : {}) as { address?: string; lat?: number; lng?: number };
  const [address, setAddress] = useState(v.address ?? "");
  const [lat, setLat] = useState(v.lat === undefined ? "" : String(v.lat));
  const [lng, setLng] = useState(v.lng === undefined ? "" : String(v.lng));
  const [error, setError] = useState<string | null>(null);
  const url = mapsUrl(value);
  return (
    <span className="flex items-center">
      <Pop
        label={label}
        width="w-80"
        display={<span className="truncate text-ink-2">{placeText(value)}</span>}
      >
        {(close) => (
          <form
            className="flex flex-col gap-2"
            onSubmit={(e) => {
              e.preventDefault();
              if ((lat === "") !== (lng === "")) return setError(t("placeBoth"));
              if (lat !== "" && !(Math.abs(Number(lat)) <= 90 && Math.abs(Number(lng)) <= 180)) return setError(t("placeRange"));
              setError(null);
              onChange(address.trim() || lat ? { address: address.trim(), ...(lat !== "" ? { lat: Number(lat), lng: Number(lng) } : {}) } : null);
              close();
            }}
          >
            <input autoFocus value={address} onChange={(e) => setAddress(e.target.value)} maxLength={500} placeholder={t("address")} aria-label={t("address")} className={smallInput} />
            <div className="grid grid-cols-2 gap-2">
              <input value={lat} onChange={(e) => setLat(e.target.value)} inputMode="decimal" placeholder={t("latitude")} aria-label={t("latitude")} className={cx(smallInput, "num")} />
              <input value={lng} onChange={(e) => setLng(e.target.value)} inputMode="decimal" placeholder={t("longitude")} aria-label={t("longitude")} className={cx(smallInput, "num")} />
            </div>
            {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
            <div className="flex items-center gap-2">
              <button type="submit" className={btnPrimary}>{t("save")}</button>
              <button type="button" className={btnSoft} onClick={() => (onChange(null), setAddress(""), setLat(""), setLng(""), close())}>{t("clear")}</button>
              {url ? (
                <a href={url} target="_blank" rel="noreferrer" className="ml-auto inline-flex items-center gap-1 text-sm text-accent-text underline-offset-2 hover:underline">
                  {t("openInMaps")} <IconArrowUpRight size={12} />
                </a>
              ) : null}
            </div>
          </form>
        )}
      </Pop>
      {url ? (
        <a href={url} target="_blank" rel="noreferrer" aria-label={t("openPlace", { place: placeText(value) })} className="mr-1 grid size-6 shrink-0 place-items-center rounded-xs text-ink-3 hover:bg-hover hover:text-ink">
          <IconLink size={14} />
        </a>
      ) : null}
    </span>
  );
}

/* ---------- verification and approval ---------- */

function VerificationCell({ prop, value, label, onChange, people }: Props) {
  const zone = useUserLocale().timeZone;
  const t = useTranslations("database.more");
  const cfg = verificationConfig(prop.config);
  const me = useMe();
  const state = verifyState(cfg, value);
  const v = (value && typeof value === "object" ? value : null) as { by: string; at: string; owner?: string } | null;
  const [owner, setOwner] = useState<string | null>(null);
  const end = v ? verifyExpiry(cfg, v.at) : null;
  return (
    <Pop label={label} display={<StateChip type="verification" id={state} />}>
      {(close) => (
        <>
          {v ? (
            <p className="text-sm text-ink-2">
              {t("verifiedBy", { state, name: nameOf(people, v.by) || t("someone"), date: dayOf(v.at, zone) })}
              {v.owner ? <><br />{t("ownerName", { name: nameOf(people, v.owner) || t("someone") })}</> : null}
              {end !== null ? <><br />{t("expiresOn", { state, date: dayOf(new Date(end).toISOString(), zone) })}</> : <><br />{t("noExpiry")}</>}
            </p>
          ) : (
            <p className="text-sm text-ink-3">{t("notVerified")}{cfg.expiryDays ? ` ${t("lasts", { days: cfg.expiryDays })}` : ""}</p>
          )}
          <label className="flex items-center gap-2 text-sm text-ink-3">
            {t("owner")}
            <select value={owner ?? v?.owner ?? me?.id ?? ""} onChange={(e) => setOwner(e.target.value)} className={cx(smallInput, "flex-1")}>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <div className="flex gap-2">
            <button type="button" disabled={!me} className={btnPrimary} onClick={() => (onChange({ by: me!.id, at: new Date().toISOString(), owner: owner ?? v?.owner ?? me!.id }), close())}>
              {state === "verified" ? t("verifyAgain") : t("verify")}
            </button>
            {v ? <button type="button" className={btnSoft} onClick={() => (onChange(null), close())}>{t("remove")}</button> : null}
          </div>
        </>
      )}
    </Pop>
  );
}

function ApprovalCell({ prop, value, label, onChange, people, row }: Props) {
  const zone = useUserLocale().timeZone;
  const t = useTranslations("database.more");
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const cfg = approvalConfig(prop.config);
  const me = useMe();
  const state = approvalState(value);
  const v = (value && typeof value === "object" ? value : null) as { state: string; by: string; at: string; comment?: string } | null;
  const [comment, setComment] = useState("");
  const allowed = Boolean(me && cfg.approvers.includes(me.id));
  const at = useAtMention({ ref: commentRef, set: setComment });
  const decide = (s: "approved" | "rejected" | "changes", close: () => void) => {
    onChange({ state: s, by: me!.id, at: new Date().toISOString(), ...(comment.trim() ? { comment: comment.trim() } : {}) });
    const userIds = at.taken(comment);
    if (row?.id && userIds.length) void notifyTextMentions({ pageId: row.id, field: `${prop.id}:comment`, userIds, text: comment }).catch(() => {});
    setComment("");
    close();
  };
  return (
    <Pop label={label} display={<StateChip type="approval" id={state} />}>
      {(close) => (
        <>
          <p className="text-sm text-ink-3">{t("approvers", { names: cfg.approvers.map((id) => nameOf(people, id)).filter(Boolean).join(", ") || t("noApprovers") })}</p>
          {v ? (
            <p className="text-sm text-ink-2">
              {nameOf(people, v.by) || t("someoneCapital")} · {dayOf(v.at, zone)}
              {v.comment ? <><br />“{v.comment}”</> : null}
            </p>
          ) : null}
          {allowed ? (
            <>
              <textarea ref={commentRef} value={comment} onChange={(e) => (at.change(e.target.value), setComment(e.target.value))} onKeyDown={(e) => at.key(e) && e.preventDefault()} {...at.aria} maxLength={1000} rows={2} placeholder={t("commentOptional")} aria-label={t("comment")} className={cx(smallInput, "h-auto py-1.5")} />
              <div className="flex flex-wrap gap-2">
                <button type="button" className={btnPrimary} onClick={() => decide("approved", close)}>{t("approve")}</button>
                <button type="button" className={btnSoft} onClick={() => decide("changes", close)}>{t("requestChanges")}</button>
                <button type="button" className={btnSoft} onClick={() => decide("rejected", close)}>{t("reject")}</button>
                {v ? <button type="button" className={btnSoft} onClick={() => (onChange(null), close())}>{t("reset")}</button> : null}
              </div>
              {at.menu}
            </>
          ) : (
            <p className="text-sm text-ink-3">{t("onlyApprovers")}</p>
          )}
        </>
      )}
    </Pop>
  );
}

/* ---------- age / SLA and status history ---------- */

/** src/lib/props/more.ts spanText, in the language files' words. */
function useSpanText() {
  const t = useTranslations("labels.span");
  return (min: number) => {
    const m = Math.max(0, Math.round(min));
    if (m < 60) return t("m", { m });
    if (m < 1440) return m % 60 ? t("hm", { h: Math.floor(m / 60), m: m % 60 }) : t("h", { h: m / 60 });
    const d = Math.floor(m / 1440);
    const h = Math.floor((m % 1440) / 60);
    return h ? t("dh", { d, h }) : t("d", { d });
  };
}
const SLA_ICON_COLOR = { "on-track": "var(--tag-green-ink)", "at-risk": "var(--tag-amber-ink)", breached: "var(--tag-red-ink)" } as const;
export function SlaDisplay({ row, prop }: { row?: AnyRow; prop: AnyProp }) {
  const t = useTranslations("database.more");
  const spanText = useSpanText();
  const cfg = slaConfig(prop.config);
  const elapsed = row ? slaElapsed(row, cfg) : null;
  const s = slaState(cfg, elapsed);
  if (!s || elapsed === null) return <span className="flex h-9 items-center px-2 text-ink-4" aria-label={prop.name}>—</span>;
  return (
    <span className="flex h-9 min-w-0 items-center gap-2 px-2" title={t("spanOfTarget", { elapsed: spanText(elapsed), target: spanText(cfg.targetMinutes) })}>
      <span aria-hidden className="size-2 shrink-0 rounded-full" style={{ background: SLA_ICON_COLOR[s] }} />
      <StateChip type="sla" id={s} />
      <span className="num truncate text-ink-3">{spanText(elapsed)}</span>
    </span>
  );
}
function HistoryDisplay({ row, prop }: { row?: AnyRow; prop: AnyProp }) {
  const t = useTranslations("database.more");
  const spanText = useSpanText();
  const h = row ? historyOfRow(row, prop.id) : null;
  if (!h) return <span className="flex h-9 items-center px-2 text-ink-4">—</span>;
  const parts = Object.entries(h.per).filter(([, ms]) => ms >= 60_000);
  return (
    <span className="flex h-9 min-w-0 items-center gap-1.5 overflow-hidden px-2" title={[`${spanText(h.total / 60_000)} ${h.done ? t("cycle") : t("soFar")}`, ...(parts.length ? [parts.map(([id, ms]) => `${h.names?.[id] || t("removed")} ${spanText(ms / 60_000)}`).join(", ")] : [])].join(" · ")}>
      <span className="num shrink-0 font-medium text-ink">{spanText(h.total / 60_000)}</span>
      <span className="shrink-0 text-xs text-ink-3">{h.done ? t("cycle") : t("soFar")}</span>
      {parts.map(([id, ms]) => (
        <span key={id} className="inline-flex shrink-0 items-center gap-1 text-xs text-ink-2">
          <span aria-hidden className="size-1.5 rounded-full" style={{ background: `var(--tag-${h.colors?.[id] ?? "gray"})` }} />
          {h.names?.[id] ?? t("removed")} {spanText(ms / 60_000)}
        </span>
      ))}
    </span>
  );
}

/* ---------- color and icon ---------- */

const SWATCHES = ["#ef4444", "#f97316", "#f59e0b", "#84cc16", "#22c55e", "#14b8a6", "#06b6d4", "#3b82f6", "#6366f1", "#a855f7", "#ec4899", "#64748b", "#000000", "#ffffff"];
function ColorCell({ value, label, onChange }: Props) {
  const t = useTranslations("database.more");
  const hex = typeof value === "string" ? value : null;
  const [draft, setDraft] = useState(hex ?? "");
  useEffect(() => setDraft(hex ?? ""), [hex]);
  const put = (s: string) => {
    try {
      onChange(cleanHex(s));
    } catch {
      /* not a colour yet */
    }
  };
  return (
    <Pop
      label={label}
      width="w-64"
      display={
        hex ? (
          <>
            <span aria-hidden className="size-4 shrink-0 rounded-xs outline-1 -outline-offset-1 outline-black/15" style={{ background: hex }} />
            <span className="num truncate text-ink-2">{hex}</span>
          </>
        ) : null
      }
    >
      {(close) => (
        <>
          <div className="flex items-center gap-2">
            <input type="color" aria-label={t("pickColour")} value={hex ?? "#3b82f6"} onChange={(e) => put(e.target.value)} className="h-8 w-10 shrink-0 cursor-pointer rounded-sm border border-line-input bg-field p-0.5" />
            <input value={draft} onChange={(e) => (setDraft(e.target.value), /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.test(e.target.value.trim()) && put(e.target.value))} placeholder="#3b82f6" aria-label={t("hexCode")} maxLength={7} className={cx(smallInput, "num")} />
          </div>
          <div className="flex flex-wrap gap-1.5">
            {SWATCHES.map((c) => (
              <button key={c} type="button" aria-label={c} onClick={() => put(c)} className="size-5 rounded-full outline-1 -outline-offset-1 outline-black/15 focus-visible:outline-2 focus-visible:outline-(--accent-mark)" style={{ background: c, boxShadow: hex === c ? `0 0 0 2px var(--overlay), 0 0 0 3.5px ${inkOn(c) === "#000" ? "#000" : c}` : undefined }} />
            ))}
          </div>
          <button type="button" className={cx(btnSoft, "self-start")} onClick={() => (onChange(null), close())}>{t("clear")}</button>
        </>
      )}
    </Pop>
  );
}

const EMOJI = "⭐ 🔥 ✅ ❌ ⚠️ 🚀 💡 🎯 🏆 ❤️ 👍 👎 🐞 🔒 🔑 📌 📎 📅 ⏰ 💰 📦 🧪 🛠️ 📝 📣 🎉 🌱 ⚡ 🧩 🔔 🟢 🟡 🔴 🔵 🟣 ⚪ ⚫ 🏁 🚧 💬".split(" ");
function IconCell({ value, label, onChange }: Props) {
  const errText = useErrorText();
  const t = useTranslations("database.more");
  const v = typeof value === "string" ? value : "";
  const [draft, setDraft] = useState("");
  const [error, setError] = useState<string | null>(null);
  const put = (s: string, close: () => void) => {
    try {
      onChange(cleanIcon(s));
      setError(null);
      close();
    } catch (e) {
      setError(errText(e));
    }
  };
  return (
    <Pop label={label} width="w-72" display={<span className="text-lg leading-none">{v}</span>}>
      {(close) => (
        <>
          <div className="grid grid-cols-8 gap-1">
            {EMOJI.map((e) => (
              <button key={e} type="button" aria-label={e} onClick={() => put(e, close)} className={cx("grid size-7 place-items-center rounded-sm text-lg hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)", e === v && "bg-active")}>
                {e}
              </button>
            ))}
          </div>
          <form className="flex items-center gap-2" onSubmit={(e) => (e.preventDefault(), draft.trim() && put(draft, close))}>
            <input value={draft} onChange={(e) => setDraft(e.target.value)} placeholder={t("emojiPlaceholder")} aria-label={t("anyEmoji")} className={smallInput} />
            <button type="submit" className={btnSoft}>{t("set")}</button>
          </form>
          {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
          {v ? <button type="button" className={cx(btnSoft, "self-start")} onClick={() => (onChange(null), close())}>{t("clear")}</button> : null}
        </>
      )}
    </Pop>
  );
}

/* ---------- barcode / QR ---------- */

export function CodeSvg({ format, text, size = 28, label }: { format: "qr" | "code39"; text: string; size?: number; label?: string }) {
  const t = useTranslations("database.more");
  if (format === "qr") {
    const m = qrMatrix(text);
    if (!m) return <span className="text-xs text-danger-ink">{t("tooLong")}</span>;
    const n = m.length + 4;
    const d = m.flatMap((row, r) => row.map((on, c) => (on ? `M${c + 2} ${r + 2}h1v1h-1z` : ""))).join("");
    return (
      <svg role="img" aria-label={label ?? t("qrOf", { text })} width={size} height={size} viewBox={`0 0 ${n} ${n}`} shapeRendering="crispEdges" className="shrink-0 rounded-xs">
        <rect width={n} height={n} fill="#fff" />
        <path d={d} fill="#000" />
      </svg>
    );
  }
  const { bars, width } = code39Bars(text);
  const w = width + 20;
  return (
    <svg role="img" aria-label={label ?? t("barcodeOf", { text })} width={(size * w) / 14} height={size} viewBox={`0 0 ${w} 14`} preserveAspectRatio="none" shapeRendering="crispEdges" className="shrink-0 rounded-xs">
      <rect width={w} height={14} fill="#fff" />
      {bars.map(([x, bw], i) => (
        <rect key={i} x={x + 10} y={1} width={bw} height={12} fill="#000" />
      ))}
    </svg>
  );
}
function BarcodeCell({ prop, value, label, onChange }: Props) {
  const t = useTranslations("database.more");
  const { format } = barcodeConfig(prop.config);
  const v = typeof value === "string" ? value : "";
  return (
    <span className="flex items-center">
      <Draft aria-label={label} value={v} placeholder={format === "qr" ? t("textOrLink") : "A-Z, 0-9, - . $ / + %"} onCommit={(s) => onChange(s.trim() || null)} />
      {v ? (
        <RP.Root>
          <RP.Trigger aria-label={t("showLarger", { value: v })} className="mr-1 grid shrink-0 place-items-center rounded-xs outline-none focus-visible:outline-2 focus-visible:outline-(--accent-mark)">
            <CodeSvg format={format} text={v} size={26} />
          </RP.Trigger>
          <RP.Portal>
            <RP.Content align="end" sideOffset={4} collisionPadding={12} className="pop-in z-50 flex flex-col items-center gap-2 rounded-md bg-overlay p-3 shadow-lg">
              <CodeSvg format={format} text={v} size={format === "qr" ? 200 : 90} />
              <span className="num max-w-56 truncate text-sm text-ink-2">{v}</span>
            </RP.Content>
          </RP.Portal>
        </RP.Root>
      ) : null}
    </span>
  );
}

/* ---------- signature ---------- */

function SignaturePad({ onSave, busy }: { onSave: (blob: Blob) => void; busy: boolean }) {
  const t = useTranslations("database.more");
  const ref = useRef<HTMLCanvasElement>(null);
  const [inked, setInked] = useState(false);
  const last = useRef<[number, number] | null>(null);
  const at = (e: React.PointerEvent) => {
    const r = ref.current!.getBoundingClientRect();
    return [((e.clientX - r.left) / r.width) * 320, ((e.clientY - r.top) / r.height) * 140] as [number, number];
  };
  const draw = (e: React.PointerEvent) => {
    if (!last.current) return;
    const c = ref.current!.getContext("2d")!;
    const p = at(e);
    c.lineWidth = 2.2;
    c.lineCap = "round";
    c.strokeStyle = "#111";
    c.beginPath();
    c.moveTo(...last.current);
    c.lineTo(...p);
    c.stroke();
    last.current = p;
    setInked(true);
  };
  const clear = () => {
    const c = ref.current!.getContext("2d")!;
    c.clearRect(0, 0, 320, 140);
    setInked(false);
  };
  return (
    <>
      <canvas
        ref={ref}
        width={320}
        height={140}
        aria-label={t("signHere")}
        onPointerDown={(e) => (e.currentTarget.setPointerCapture(e.pointerId), (last.current = at(e)), draw(e))}
        onPointerMove={draw}
        onPointerUp={() => (last.current = null)}
        className="h-[140px] w-full touch-none rounded-sm border border-dashed border-line-input bg-white"
      />
      <div className="flex gap-2">
        <button type="button" disabled={!inked || busy} className={btnPrimary} onClick={() => ref.current!.toBlob((b) => b && onSave(b), "image/png")}>
          {busy ? t("saving") : t("sign")}
        </button>
        <button type="button" disabled={!inked} className={btnSoft} onClick={clear}>{t("clearPad")}</button>
      </div>
    </>
  );
}
function SignatureCell({ value, label, onChange, row, people }: Props) {
  const errText = useErrorText();
  const zone = useUserLocale().timeZone;
  const t = useTranslations("database.more");
  const me = useMe();
  const v = (value && typeof value === "object" ? value : null) as { url: string; by: string; at: string } | null;
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async (blob: Blob, close: () => void) => {
    if (!me) return;
    setBusy(true);
    try {
      const url = await uploadFile(new File([blob], "signature.png", { type: "image/png" }), row?.id);
      onChange({ url, name: "signature.png", by: me.id, at: new Date().toISOString() });
      setError(null);
      close();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Pop
      label={label}
      width="w-[22rem]"
      display={
        v ? (
          <>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={v.url} alt={t("signature")} className="h-6 max-w-20 shrink-0 rounded-xs bg-white object-contain" />
            <span className="truncate text-sm text-ink-3">{nameOf(people, v.by)} · {dayOf(v.at, zone)}</span>
          </>
        ) : null
      }
    >
      {(close) => (
        <>
          {v ? <p className="text-sm text-ink-3">{t("signedBy", { name: nameOf(people, v.by) || t("someone"), date: dayOf(v.at, zone) })}</p> : null}
          <SignaturePad busy={busy} onSave={(b) => void save(b, close)} />
          {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
          {v ? <button type="button" className={cx(btnSoft, "self-start")} onClick={() => (onChange(null), close())}>{t("removeSignature")}</button> : null}
        </>
      )}
    </Pop>
  );
}

/* ---------- vote ---------- */

function VoteCell({ value, label, onChange }: Props) {
  const me = useMe();
  const list = Array.isArray(value) ? (value as string[]) : [];
  const mine = Boolean(me && list.includes(me.id));
  return (
    <span className="flex h-9 items-center px-2">
      <button
        type="button"
        aria-label={label}
        aria-pressed={mine}
        disabled={!me}
        onClick={() => {
          const next = mine ? list.filter((x) => x !== me!.id) : [...list, me!.id];
          onChange(next.length ? next : null);
        }}
        className={cx("inline-flex h-6 items-center gap-1 rounded-sm border px-1.5 text-sm font-medium outline-none transition-colors focus-visible:outline-2 focus-visible:outline-(--accent-mark)", mine ? "border-accent bg-accent-soft text-accent-text" : "border-line text-ink-3 hover:bg-hover hover:text-ink")}
      >
        <svg aria-hidden width="10" height="10" viewBox="0 0 10 10" fill={mine ? "currentColor" : "none"} stroke="currentColor" strokeWidth="1.4" strokeLinejoin="round">
          <path d="M5 1.5 9 8H1z" />
        </svg>
        <span className="num">{list.length}</span>
      </button>
    </span>
  );
}

/* ---------- entry ---------- */

export function MoreCell(p: Props): ReactNode {
  switch (p.prop.type as MoreType) {
    case "rating": return <RatingCell {...p} />;
    case "progress": return <ProgressCell {...p} />;
    case "currency": return <CurrencyCell {...p} />;
    case "time": return <TimeCell {...p} />;
    case "place": return <PlaceCell {...p} />;
    case "verification": return <VerificationCell {...p} />;
    case "approval": return <ApprovalCell {...p} />;
    case "sla": return <SlaDisplay row={p.row} prop={p.prop} />;
    case "status_history": return <HistoryDisplay row={p.row} prop={p.prop} />;
    case "color": return <ColorCell {...p} />;
    case "icon": return <IconCell {...p} />;
    case "barcode": return <BarcodeCell {...p} />;
    case "signature": return <SignatureCell {...p} />;
    case "vote": return <VoteCell {...p} />;
  }
}
