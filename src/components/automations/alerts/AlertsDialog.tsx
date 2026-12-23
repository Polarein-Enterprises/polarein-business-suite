"use client";

/*
 * 7.9 AU-1, AU-4: a table's alerts, opened from its ••• menu. Three screens in one dialog: the list, one rule's form and
 * its firing log. The server decides who may do what (alert-actions); this shows it.
 */
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { useCallback, useEffect, useState, useTransition } from "react";
import type { Person } from "@/components/database/cells";
import { Button, IconButton } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { Dialog } from "@/components/ui/Dialog";
import { IconBell, IconChevronLeft, IconClock, IconPlus, IconTrash } from "@/components/ui/icons";
import { Skeleton, SkeletonGroup } from "@/components/ui/Skeleton";
import { Switch } from "@/components/ui/Switch";
import { READY_MADE_KEYS } from "@/lib/automations/types";
import { formatRelative } from "@/lib/format";
import { useUserLocale } from "@/i18n/user-locale";
import type { Prop } from "@/lib/props/types";
import { alertRuleLog, deleteAlertRule, listAlertRules, muteAlertRule, saveAlertRule, setAlertRuleStatus } from "@/server/alert-actions";
import { conditionProblem } from "../ConditionPicker";
import { conditionWords } from "@/lib/automations/condition-words";
import { describeRule, type Named, type Words } from "./describe";
import { blank, missing, NO_FILTER, NOBODY, readyMade, toInput, type RuleDraft } from "./draft";
import { RuleForm } from "./RuleForm";

type List = Extract<Awaited<ReturnType<typeof listAlertRules>>, { ok: true }>["data"];
type Rule = List["rules"][number];
type Log = Extract<Awaited<ReturnType<typeof alertRuleLog>>, { ok: true }>["data"];
type Screen = { name: "list" } | { name: "form"; start: string } | { name: "log"; rule: Rule; log: Log | null };

const touch = "pointer-coarse:size-11";

/** A saved rule as the form edits it. */
function draftOf(r: Rule): RuleDraft {
  const c = r.config!;
  return {
    id: r.id, revision: r.revision, name: r.name, scope: r.scope, triggerKind: r.triggerKind, templateKey: (r.templateKey as RuleDraft["templateKey"]) ?? null,
    trigger: c.triggerConfig as RuleDraft["trigger"], filter: (c.filter as RuleDraft["filter"] | null) ?? NO_FILTER,
    recipients: { ...NOBODY, ...c.recipients }, channels: c.channels, slackTarget: c.slackTarget, message: c.messageTemplate ?? "",
  };
}

export function AlertsDialog({ tableId, props, people, views, activeViewId, open, onOpenChange }: {
  tableId: string;
  props: Prop[];
  /** Everyone a condition can compare a Person column with. */
  people: Person[];
  views: (Named & { personal?: boolean })[];
  activeViewId?: string | null;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const t = useTranslations("alerts");
  const words = t as unknown as Words;
  const rules = useTranslations("databaseViews") as unknown as Words;
  const locale = useLocale();
  const userLocale = useUserLocale();
  const [data, setData] = useState<List | null>(null);
  const [failed, setFailed] = useState<string | null>(null);
  const [screen, setScreen] = useState<Screen>({ name: "list" });
  const [draft, setDraft] = useState<RuleDraft | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, start] = useTransition();

  const load = useCallback(async () => {
    try {
      const r = await listAlertRules(tableId);
      if (r.ok) setData(r.data);
      setFailed(r.ok ? null : r.error);
    } catch {
      setFailed("");
    }
  }, [tableId]);
  useEffect(() => {
    if (open) void load();
  }, [open, load]);

  const dirty = screen.name === "form" && JSON.stringify(draft) !== screen.start;
  const mayLeave = () => !dirty || confirm(t("dialog.discard"));
  const back = () => {
    setScreen({ name: "list" });
    setDraft(null);
    setError(null);
  };
  const close = (o: boolean) => {
    if (!o) back();
    onOpenChange(o);
  };
  const edit = (d: RuleDraft) => {
    setDraft(d);
    setError(null);
    setScreen({ name: "form", start: JSON.stringify(d) });
  };
  /** A change to a rule in the list: done, then the list is read again. */
  const act = (fn: () => Promise<{ ok: boolean; error?: string }>) =>
    start(async () => {
      try {
        const r = await fn();
        setError(r.ok ? null : (r.error ?? null));
      } catch {
        setError(t("dialog.actionFailed"));
      }
      await load();
    });

  const broken = draft ? conditionProblem(draft.filter, props, people) : null;
  const reason = broken?.key ?? (draft ? missing(draft) : null);
  const save = () => {
    if (!draft || !data || reason || busy) return;
    start(async () => {
      try {
        const r = await saveAlertRule(toInput(draft, tableId, data.me));
        // The list is read again: after "someone else changed it", opening the alert shows their state. The form keeps mine.
        if (!r.ok) return setError(r.error), load();
      } catch {
        return setError(t("dialog.actionFailed"));
      }
      await load();
      back();
    });
  };
  const openLog = (rule: Rule) => {
    setScreen({ name: "log", rule, log: null });
    setError(null);
    alertRuleLog(rule.id).then((r) => (r.ok ? setScreen({ name: "log", rule, log: r.data }) : setError(r.error)), () => setError(t("dialog.actionFailed")));
  };

  const title = screen.name === "form" ? t(draft?.id ? "dialog.edit" : "dialog.new") : screen.name === "log" ? t("dialog.log") : t("dialog.title");
  const sentence = (r: Rule) =>
    r.config ? describeRule(words, { ...draftOf(r), conditions: conditionWords(rules, draftOf(r).filter, props, data!.people, (count) => words("more", { count })) }, props, views, data!.people, [], locale) : null;

  return (
    <Dialog
      open={open}
      onOpenChange={close}
      beforeClose={mayLeave}
      title={title}
      className="max-w-2xl!"
      pinned
      footer={
        screen.name === "form" ? (
          <>
            {reason || error ? (
              <p role="alert" className={cx("mr-auto self-center text-sm", error ? "text-danger-ink" : "text-ink-3")}>
                {error ?? t(`form.${reason}`, { column: broken?.column ?? "" })}
              </p>
            ) : null}
            <Button variant="ghost" className="pointer-coarse:h-11" onClick={() => mayLeave() && back()}>{t("form.cancel")}</Button>
            <Button variant="primary" className="pointer-coarse:h-11" loading={busy} disabled={Boolean(reason)} onClick={save} shortcut="⌘↵">{t("form.save")}</Button>
          </>
        ) : undefined
      }
    >
      {screen.name === "log" ? (
        <div className="flex flex-col gap-2">
          <Button variant="ghost" size="sm" className="self-start pointer-coarse:h-11" icon={<IconChevronLeft size={14} />} onClick={back}>{t("dialog.back")}</Button>
          <p className="text-md font-medium text-ink">{screen.rule.name}</p>
          {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
          {!screen.log ? (
            error ? null : <Loading label={t("dialog.loading")} />
          ) : screen.log.length ? (
            <table className="w-full text-sm">
              <thead>
                <tr className="text-left text-xs text-ink-3">
                  <th className="py-1 font-medium">{t("log.row")}</th>
                  <th className="py-1 font-medium">{t("log.time")}</th>
                  <th className="py-1 font-medium">{t("log.told")}</th>
                </tr>
              </thead>
              <tbody>
                {screen.log.map((f) => (
                  <tr key={f.id} className="border-t border-line align-top">
                    <td className="py-2 pr-3 break-words">{f.rowId ? <Link href={`/p/${f.rowId}`} className="text-ink hover:underline" onClick={() => close(false)}>{f.rowTitle || t("blank")}</Link> : <span className="text-ink-3">{t("log.hiddenRow")}</span>}</td>
                    <td className="num py-2 pr-3 whitespace-nowrap text-ink-2" suppressHydrationWarning>{formatRelative(f.firedAt, userLocale, Date.now())}</td>
                    <td className="py-2 text-ink-2">
                      {f.waiting ? t("log.waiting") : t("log.count", { count: f.told })}
                      {f.note ? <span className="block text-xs text-ink-3">{f.note}</span> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="text-sm text-ink-3">{t("log.empty")}</p>
          )}
        </div>
      ) : failed !== null ? (
        <div className="flex flex-col items-start gap-2">
          <p role="alert" className="text-sm text-danger-ink">{failed || t("dialog.failed")}</p>
          <Button size="sm" className="pointer-coarse:h-11" onClick={() => void load()}>{t("dialog.retry")}</Button>
        </div>
      ) : !data ? (
        <Loading label={t("dialog.loading")} />
      ) : screen.name === "form" && draft ? (
        <form
          onSubmit={(e) => (e.preventDefault(), save())}
          onKeyDown={(e) => {
            if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) (e.preventDefault(), save());
          }}
        >
          <RuleForm tableId={tableId} draft={draft} onChange={(d) => (setDraft(d), setError(null))} props={props} views={views} people={data.people} valuePeople={people} manage={data.canManage} slack={data.slack} />
        </form>
      ) : (
        <div className="flex flex-col gap-3">
          <div className="flex flex-col gap-1">
            {READY_MADE_KEYS.map((key) => {
              const made = readyMade(key, t(`readyMade.${key}`), { props, views, activeViewId, me: data.me, manage: data.canManage });
              const why = typeof made === "string" ? t(`readyMade.${made}`) : undefined;
              return (
                <button
                  key={key}
                  type="button"
                  disabled={Boolean(why)}
                  title={why}
                  onClick={() => typeof made !== "string" && edit(made)}
                  className="flex min-h-11 items-center gap-2 rounded-md border border-line px-3 py-1.5 text-left text-sm text-ink transition-colors hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark) disabled:opacity-45 disabled:hover:bg-transparent min-[768px]:min-h-9"
                >
                  <IconBell size={14} className="shrink-0 text-ink-3" />
                  {t(`readyMade.${key}`)}
                </button>
              );
            })}
          </div>
          <Button variant="primary" className="self-start pointer-coarse:h-11" icon={<IconPlus size={14} />} onClick={() => edit(blank(data.canManage))}>{t("dialog.new")}</Button>
          {error ? <p role="alert" className="text-sm text-danger-ink">{error}</p> : null}
          {data.rules.length ? (
            <ul className="flex flex-col">
              {data.rules.map((r) => (
                <li key={r.id} className="flex flex-wrap items-center gap-x-2 gap-y-1 border-t border-line py-2">
                  <button
                    type="button"
                    disabled={!r.editable}
                    onClick={() => edit(draftOf(r))}
                    className="flex min-h-11 min-w-0 flex-1 basis-60 flex-col justify-center rounded-md px-1 text-left enabled:hover:bg-hover focus-visible:outline-2 focus-visible:outline-(--accent-mark)"
                  >
                    <span className="flex flex-wrap items-center gap-1.5 text-md font-medium text-ink">
                      {r.name}
                      {r.scope === "personal" ? <span className="rounded-sm bg-hover px-1.5 text-xs font-normal text-ink-3">{t("row.personal")}</span> : null}
                      {r.status !== "active" ? <span className={cx("rounded-sm px-1.5 text-xs font-normal", r.status === "broken" ? "bg-danger-soft text-danger-ink" : "bg-hover text-ink-3")}>{t(`row.${r.status}`)}</span> : null}
                    </span>
                    {sentence(r) ? <span className="text-sm text-ink-2">{sentence(r)}</span> : null}
                    {r.status === "broken" && r.brokenReason ? <span className="text-sm text-danger-ink">{r.brokenReason}</span> : null}
                    <span className="num text-xs text-ink-3" suppressHydrationWarning>{r.lastFiredAt ? t("row.last", { when: formatRelative(r.lastFiredAt, userLocale, Date.now()) }) : t("row.never")}</span>
                  </button>
                  <span className="ml-auto flex shrink-0 items-center gap-1">
                    {r.editable && r.status !== "broken" ? (
                      <label className="inline-flex min-h-11 min-w-11 items-center justify-center min-[768px]:min-h-8">
                        <Switch aria-label={`${r.name}: ${t(r.status === "active" ? "row.on" : "row.off")}`} checked={r.status === "active"} disabled={busy} onChange={(e) => act(() => setAlertRuleStatus(r.id, e.target.checked ? "active" : "paused"))} />
                      </label>
                    ) : null}
                    <IconButton size="sm" className={cx(touch, r.muted && "opacity-50")} aria-pressed={r.muted} label={t(r.muted ? "row.unmute" : "row.mute")} disabled={busy} icon={<IconBell size={14} />} onClick={() => act(() => muteAlertRule(r.id, !r.muted))} />
                    {r.editable ? (
                      <>
                        <IconButton size="sm" className={touch} label={t("row.log")} icon={<IconClock size={14} />} onClick={() => openLog(r)} />
                        <IconButton size="sm" className={touch} label={t("row.delete")} disabled={busy} icon={<IconTrash size={14} />} onClick={() => confirm(t("row.confirmDelete", { name: r.name })) && act(() => deleteAlertRule(r.id))} />
                      </>
                    ) : null}
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-sm text-ink-3">{t("dialog.empty")}</p>
          )}
        </div>
      )}
    </Dialog>
  );
}

function Loading({ label }: { label: string }) {
  return (
    <SkeletonGroup label={label} className="flex flex-col gap-3 py-1">
      <Skeleton w="70%" />
      <Skeleton w="90%" />
      <Skeleton w="55%" />
    </SkeletonGroup>
  );
}
