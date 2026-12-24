"use client";

/*
 * Settings, VS Code style: categories at the left, a search box, one row per setting with a
 * "Modified" marker and Reset, and a JSON view like settings.json. Two layers: "For me" (users.settings)
 * and "Workspace defaults" (workspaces.settings), which everyone inherits until they pick their own.
 * Changes preview at once by setting the CSS variables and data attributes on <html>, and save after a short pause.
 */
import { useTranslations } from "next-intl";
import { useEffect, useId, useRef, useState } from "react";
import {
  ALL_VARS,
  DEFAULTS,
  FAMILIES,
  LH_MAX,
  LH_MIN,
  PERSON_DEFS,
  SECTIONS,
  SIZE_MAX,
  SIZE_MIN,
  WORKSPACE_DEFS,
  allSettingsSchema,
  isFamilyId,
  normalize,
  parseSettingsJson,
  resolveSettings,
  settingsSchema,
  toCssVars,
  toDataAttrs,
  type SettingDef,
  type SettingKey,
  type Settings,
} from "@/lib/appearance";
import { workspaceSettingsSchema } from "@/lib/workspace-settings";
import { saveSettings, saveWorkspaceSettings } from "@/server/settings-actions";
import { FORMAT_KEYS } from "@/lib/general-settings";
import { saveMyGeneralSettings, saveWorkspaceGeneralSettings } from "@/server/general/general-settings-actions";
import { FormatExample, UnsetOption, UseComputerZone } from "./RegionSettings";
import { Button } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Input, Textarea, fieldClass, selectClass as sharedSelect } from "@/components/ui/Input";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCheck, IconPage } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { fontLabel, MORE_FONTS } from "@/lib/page-fonts";
import { Switch } from "@/components/ui/Switch";

const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

/** Live preview: set every variable and data attribute on <html>; "initial" makes an unset section fall back to the global value. */
function applyPreview(s: Settings) {
  const vars = toCssVars(s);
  for (const k of ALL_VARS) document.documentElement.style.setProperty(k, vars[k] ?? "initial");
  for (const [attr, v] of Object.entries(toDataAttrs(s))) document.documentElement.setAttribute(attr, v);
}


/** The drawn label of a setting's choice; a value outside the list is shown as it is. */
function useChoiceLabel(def: SettingDef) {
  const t = useTranslations("settings.choices");
  return (v: string) => (def.choices?.some(([c]) => c === v) ? t(`${def.key}.${v.replace(".", "_")}`) : v);
}
type SetFn = (key: SettingKey, value: string | number | boolean | undefined) => void;
export type Scope = "me" | "workspace";

/** The Appearance group, in this order; the other theme keys sit under Advanced. */
const APPEARANCE_KEYS: SettingKey[] = ["ui.theme", "ui.accent", "ui.density", "ui.motion", "ui.sidebarWidth"];
const isSection = (s: string) => (SECTIONS as readonly string[]).includes(s);

/** Groups in display order; a setting lands in the first group that has it. ("appearance" is the whole editor's id, for the phone CSS.) */
const GROUPS: { anchor: string; has: (d: SettingDef) => boolean }[] = [
  { anchor: "theme", has: (d) => APPEARANCE_KEYS.includes(d.key) },
  { anchor: "typography", has: (d) => d.section === "global" || d.key === "editor.lineHeight" },
  { anchor: "pages", has: (d) => d.section === "pages" },
  { anchor: "formats", has: (d) => d.section === "formats" },
  { anchor: "notifications", has: (d) => d.section === "notifications" },
  { anchor: "workspace-only", has: (d) => d.section === "workspace" },
  { anchor: "advanced", has: (d) => d.section === "theme" || isSection(d.section) },
];
const groupRank = (d: SettingDef) => {
  const i = APPEARANCE_KEYS.indexOf(d.key);
  return i >= 0 ? i : d.section === "theme" ? 10 : 20;
};

/** Choice settings shown as a segmented control, with their option order. */
const SEGMENTED: Partial<Record<SettingKey, string[]>> = {
  "ui.density": ["compact", "default", "comfortable"],
  "ui.motion": ["full", "reduced", "off"],
  "pages.width": ["default", "wide", "full"],
};
/** "Reduced (fades only)" → "Reduced": short labels for cards, swatches and segments. */
const short = (label: string) => label.replace(/\s*\(.*\)$/, "");

/** Swatch colours: the light-theme accent of each data-accent in globals.css (lightness 0.57, chroma 0.19 unless overridden). */
const SWATCH: Record<string, [bg: string, check: string]> = {
  blue: ["oklch(0.57 0.19 254)", "white"],
  indigo: ["oklch(0.57 0.19 277)", "white"],
  purple: ["oklch(0.57 0.19 300)", "white"],
  pink: ["oklch(0.57 0.19 355)", "white"],
  teal: ["oklch(0.55 0.11 195)", "white"],
  green: ["oklch(0.55 0.15 152)", "white"],
  amber: ["oklch(0.74 0.15 70)", "oklch(0.2 0.02 70)"],
  mono: ["var(--ink)", "var(--canvas)"],
};

/**
 * The settings rows for one scope: "me" (Account ▸ Preferences or Notifications) or "workspace" (Organisation ▸
 * Defaults). `only` picks the Notifications group, or everything but it.
 */
export function SettingsEditor({
  initial,
  workspace: initialWorkspace,
  scope,
  only,
  stored,
  firm,
}: {
  initial: Settings;
  workspace: Settings;
  scope: Scope;
  only?: "notifications" | "preferences";
  /** 7.8: the date and number choices really stored at this level; left out under "View as". */
  stored?: Record<string, unknown>;
  /** 7.8: the organisation's stored choices, for a person's example. */
  firm?: Record<string, unknown>;
}) {
  const t = useTranslations("settings.editor");
  const ts = useTranslations("settings");
  const [mine, setMine] = useState(initial);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [query, setQuery] = useState("");
  const [json, setJson] = useState<string | null>(null);
  const [asking, setAsking] = useState(false);
  const [jsonErrors, setJsonErrors] = useState<string[]>([]);
  const [status, setStatus] = useState<string>("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  // 7.8: `normalize` drops a choice equal to the built-in, but picking one is real (format.ts prints it). Those are
  // remembered here and saved by name after the usual save; `unsaved` keeps them until that works.
  const [picked, setPicked] = useState<Settings>(() => Object.fromEntries(FORMAT_KEYS.filter((k) => stored?.[k] !== undefined).map((k) => [k, stored![k]])) as Settings);
  const unsaved = useRef<Record<string, unknown>>({});
  const isFormat = (k: SettingKey) => !!stored && (FORMAT_KEYS as readonly string[]).includes(k);

  // What a value falls back to when unset: built-in for the workspace, built-in + workspace for a person.
  const inherited = resolveSettings(DEFAULTS, workspace, null);
  const base = scope === "me" ? inherited : DEFAULTS;
  const settings = scope === "me" ? mine : workspace;

  const commit = (raw: Settings, delay = 400) => {
    const next = normalize(raw, base);
    if (scope === "me") setMine(next);
    else setWorkspace(next);
    applyPreview(scope === "me" ? resolveSettings(DEFAULTS, workspace, next) : resolveSettings(DEFAULTS, next, mine));
    setStatus(t("saving"));
    clearTimeout(timer.current);
    const save = scope === "me" ? saveSettings : saveWorkspaceSettings;
    timer.current = setTimeout(async () => {
      let r: { ok: boolean; error?: string } = await save(next);
      const named = { ...unsaved.current };
      if (r.ok && Object.keys(named).length) {
        r = await (scope === "me" ? saveMyGeneralSettings : saveWorkspaceGeneralSettings)(named);
        if (r.ok) for (const [k, v] of Object.entries(named)) if (unsaved.current[k] === v) delete unsaved.current[k];
      }
      setStatus(r.ok ? t("saved") : (r.error ?? ""));
    }, delay);
  };
  const set: SetFn = (key, value) => {
    if (isFormat(key)) {
      unsaved.current[key] = value ?? null;
      setPicked((p) => ({ ...p, [key]: value }));
    }
    commit({ ...settings, [key]: value });
  };
  /** What the rows show: a stored built-in counts as chosen. */
  const shown: Settings = { ...picked, ...settings };

  const q = query.trim().toLowerCase();
  const visible = (scope === "me" ? PERSON_DEFS : WORKSPACE_DEFS).filter((d) => !q || `${d.title} ${d.key} ${d.description} ${ts(`titles.${d.key}`)} ${ts(`descriptions.${d.key}`)}`.toLowerCase().includes(q));
  const groups = GROUPS.filter((g) => !only || (only === "notifications") === (g.anchor === "notifications")).map((g) => ({ ...g, defs: visible.filter((d) => GROUPS.find((x) => x.has(d)) === g).sort((a, b) => groupRank(a) - groupRank(b)) })).filter((g) => g.defs.length);
  const modifiedCount = Object.values(shown).filter((v) => v !== undefined).length;

  const resetAll = () => {
    setAsking(false);
    setJson(json === null ? null : "{}");
    setJsonErrors([]);
    for (const k of Object.keys(picked) as SettingKey[]) unsaved.current[k] = null;
    setPicked({});
    commit({}, 0);
  };

  const saveJson = () => {
    const r = parseSettingsJson(json ?? "", scope === "me" ? settingsSchema : workspaceSettingsSchema, base);
    if (!r.ok) return setJsonErrors(r.errors);
    setJsonErrors([]);
    setJson(JSON.stringify(r.settings, null, 2));
    commit(r.settings, 0);
  };

  return (
    <div className="flex min-w-0 flex-col gap-6">
          {scope === "workspace" ? (
            <p className="text-sm text-ink-3">{t("everyoneInTheOrganisation")}</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("searchSettings")}
              aria-label={t("searchSettings")}
              disabled={json !== null}
              className="min-w-48 flex-1"
            />
            <Button
              variant={json !== null ? "primary" : "secondary"}
              aria-pressed={json !== null}
              onClick={() => {
                setJsonErrors([]);
                setJson(json === null ? JSON.stringify(settings, null, 2) : null);
              }}
            >
              {t("json")}
            </Button>
            <Button
              variant="ghost"
              disabled={!modifiedCount}
              // Workspace defaults change for everyone and can't be undone, so they are asked about; one's own are not.
              onClick={scope === "workspace" ? () => setAsking(true) : resetAll}
            >
              {t("resetAll")}
            </Button>
          </div>
          <p aria-live="polite" className="-mt-4 min-h-[18px] text-sm text-ink-3">
            {status || (modifiedCount ? t("modifiedCount", { count: modifiedCount }) : scope === "me" ? t("noSettingsOfYourOwn") : t("allBuiltInDefaults"))}
          </p>

          {json !== null ? (
            <section aria-label={t("settingsJson")} className="flex flex-col gap-2 border-t border-line pt-6">
              <p className="text-sm text-ink-3">
                {t("likeSettingsJsonOnly")}
              </p>
              <Textarea
                value={json}
                onChange={(e) => setJson(e.target.value)}
                onKeyDown={(e) => {
                  if (e.key === "s" && (e.metaKey || e.ctrlKey)) {
                    e.preventDefault();
                    saveJson();
                  }
                }}
                aria-label={t("settingsJson")}
                aria-invalid={jsonErrors.length ? true : undefined}
                aria-describedby={jsonErrors.length ? "settings-json-errors" : undefined}
                spellCheck={false}
                rows={14}
                style={{ fontFamily: `var(--font-code, ${MONO})` }}
                className="text-sm"
              />
              {jsonErrors.length ? (
                <ul id="settings-json-errors" role="alert" className="flex flex-col gap-1 text-sm text-danger-ink">
                  {jsonErrors.map((e) => (
                    <li key={e}>{e}</li>
                  ))}
                </ul>
              ) : null}
              <div className="flex gap-2">
                <Button variant="primary" onClick={saveJson} shortcut="⌘S">
                  {t("saveJson")}
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setJsonErrors([]);
                    setJson(JSON.stringify(settings, null, 2));
                  }}
                >
                  {t("revert")}
                </Button>
              </div>
            </section>
          ) : (
            <>
              {groups.map((g) => {
                const intro = g.anchor === "theme" ? (scope === "workspace" ? ts("groups.theme.workspaceIntro") : "") : g.anchor === "typography" ? "" : ts(`groups.${g.anchor}.intro`);
                return (
                  <section key={`${scope}-${g.anchor}`} id={g.anchor} aria-labelledby={`settings-${g.anchor}`} className="flex scroll-mt-10 flex-col border-t border-line pt-6">
                    <h2 id={`settings-${g.anchor}`} className="text-md font-semibold text-ink">
                      {ts(`groups.${g.anchor}.heading`)}
                    </h2>
                    {intro ? <p className="mt-0.5 text-sm text-ink-3">{intro}</p> : null}
                    <div className="mt-2 flex flex-col divide-y divide-line-faint">
                      {g.defs.map((d) => (
                        <Row
                          key={`${scope}-${d.key}`}
                          def={d}
                          settings={shown}
                          base={base}
                          unsettable={isFormat(d.key)}
                          fromWorkspace={scope === "me" && inherited[d.key] !== DEFAULTS[d.key as keyof typeof DEFAULTS]}
                          workspaceScope={scope === "workspace"}
                          set={set}
                        />
                      ))}
                      {g.anchor === "formats" ? <FormatExample mine={scope === "me" ? shown : {}} firm={scope === "me" ? { ...firm, ...workspace } : shown} /> : null}
                    </div>
                  </section>
                );
              })}
              {!groups.length ? <p className="text-sm text-ink-3">{t("noSettingsMatch", { query })}</p> : null}
            </>
          )}

          {only === "notifications" ? null : <Preview />}
          {asking ? (
            <Dialog
              open
              onOpenChange={() => setAsking(false)}
              title={t("resetAllTitle")}
              footer={
                <>
                  <Button onClick={() => setAsking(false)}>{t("cancel")}</Button>
                  <Button variant="danger" onClick={resetAll}>
                    {t("resetAll")}
                  </Button>
                </>
              }
            >
              <p className="text-sm text-ink-2">{t("resetAllBody")}</p>
            </Dialog>
          ) : null}
    </div>
  );
}

function Row({
  def,
  settings,
  base,
  fromWorkspace,
  workspaceScope,
  unsettable,
  set,
}: {
  def: SettingDef;
  settings: Settings;
  base: Settings;
  fromWorkspace: boolean;
  workspaceScope: boolean;
  unsettable: boolean;
  set: SetFn;
}) {
  const t = useTranslations("settings.editor");
  const ts = useTranslations("settings");
  const choiceLabel = useChoiceLabel(def);
  const id = useId();
  const value = settings[def.key];
  const modified = value !== undefined;
  const full = ts(`titles.${def.key}`);
  const [prefix, name] = full.includes(": ") ? full.split(": ") : ["", full];
  const fallback = base[def.key];
  const control = { id, def, value, fallback, unsettable, workspaceScope, set, describedBy: `${id}-desc`, labelledBy: `${id}-label` };
  const shownFallback = typeof fallback === "boolean" ? (fallback ? t("on") : t("off")) : choiceLabel(String(fallback));
  const segments = SEGMENTED[def.key];
  // Radio groups are named by aria-labelledby, so their title is a span rather than a <label for>.
  const group = def.key === "ui.theme" || def.key === "ui.accent" || !!segments;
  const stacked = def.key === "ui.theme" || def.kind === "text";
  const title = (
    <>
      {prefix ? <span className="font-normal text-ink-3">{prefix}: </span> : null}
      {name}
      {group && workspaceScope ? <span className="ml-2 text-xs font-normal text-ink-3">{t("workspaceDefault")}</span> : null}
    </>
  );
  return (
    <div className={cx("relative grid gap-x-8 gap-y-3 py-4", !stacked && "min-[640px]:grid-cols-[minmax(0,1fr)_auto] min-[640px]:items-center")}>
      {modified ? <span aria-hidden className="absolute inset-y-4 -left-3 w-0.5 rounded-full bg-accent" /> : null}
      <div className="flex min-w-0 flex-col gap-0.5">
        <div className="flex flex-wrap items-baseline gap-x-2">
          {group ? (
            <span id={`${id}-label`} className="text-sm font-medium text-ink">
              {title}
            </span>
          ) : (
            <label id={`${id}-label`} htmlFor={id} className="text-sm font-medium text-ink">
              {title}
            </label>
          )}
          {modified ? (
            <>
              <span className="text-xs text-ink-3">{t("modified")}</span>
              <button type="button" onClick={() => set(def.key, undefined)} className="-mx-1 rounded-xs px-1 text-xs font-medium text-accent-text hover:bg-hover">
                {t("reset")}
              </button>
            </>
          ) : null}
        </div>
        <p id={`${id}-desc`} className="text-sm text-ink-3">
          {ts(`descriptions.${def.key}`)}
          {fromWorkspace ? <span className="text-ink-2"> {t("workspaceDefaultIs", { value: shownFallback })}</span> : null}
        </p>
      </div>
      <div className="min-w-0">
        {def.key === "ui.theme" ? (
          <ThemeControl {...control} />
        ) : def.key === "ui.accent" ? (
          <AccentControl {...control} />
        ) : segments ? (
          <SegmentedControl {...control} order={segments} />
        ) : def.key === "global.fontSize" ? (
          <SliderControl {...control} />
        ) : def.kind === "family" ? (
          <FamilyControl {...control} global={(settings["global.fontFamily"] as string | undefined) ?? DEFAULTS["global.fontFamily"]} />
        ) : def.kind === "choice" ? (
          <ChoiceControl {...control} />
        ) : def.kind === "toggle" ? (
          <ToggleControl {...control} />
        ) : def.kind === "text" ? (
          <TextControl {...control} />
        ) : (
          <NumberControl {...control} />
        )}
      </div>
    </div>
  );
}

type Value = string | number | boolean | undefined;
type ControlProps = { id: string; def: SettingDef; value: Value; fallback: Value; unsettable: boolean; workspaceScope: boolean; set: SetFn; describedBy: string; labelledBy: string };

/** Fits its longest option on wide screens, up to 18 rem; full width on phones. */
const selectClass = cx(sharedSelect, "min-[640px]:w-auto min-[640px]:max-w-72");
/** Focus ring for a visually hidden radio, drawn on the visible element that wraps it. */
const radioFocus = "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-(--accent-mark)";

/** Fixed colours for the theme cards, so each card shows its theme whatever the current one is. */
const MOCK = {
  light: { canvas: "oklch(1 0 0)", sidebar: "oklch(0.97 0.002 286)", line: "oklch(0.93 0 0)", title: "oklch(0.35 0.004 286)", bar: "oklch(0.88 0.003 286)" },
  dark: { canvas: "oklch(0 0 0)", sidebar: "oklch(0.22 0.004 286)", line: "oklch(0.3 0.004 286)", title: "oklch(0.85 0.004 286)", bar: "oklch(0.38 0.005 286)" },
  black: { canvas: "oklch(0 0 0)", sidebar: "oklch(0.09 0.002 265)", line: "oklch(0.25 0.004 265)", title: "oklch(0.85 0.004 265)", bar: "oklch(0.32 0.005 265)" },
};

function Mock({ c, className }: { c: (typeof MOCK)["light"]; className?: string }) {
  return (
    <span aria-hidden className={cx("absolute inset-0 flex", className)} style={{ background: c.canvas }}>
      <span className="flex w-[30%] flex-col gap-1 p-1.5 pt-2" style={{ background: c.sidebar, borderRight: `1px solid ${c.line}` }}>
        {["70%", "50%", "60%"].map((w) => (
          <span key={w} className="h-1 rounded-full" style={{ width: w, background: c.bar }} />
        ))}
      </span>
      <span className="flex flex-1 flex-col gap-1.5 p-2">
        <span className="h-1.5 w-1/2 rounded-full" style={{ background: c.title }} />
        <span className="h-1 w-full rounded-full" style={{ background: c.bar }} />
        <span className="h-1 w-4/5 rounded-full" style={{ background: c.bar }} />
        <span className="mt-auto h-2 w-6 rounded-xs bg-accent" />
      </span>
    </span>
  );
}

/** Theme: four cards with a small picture of each theme; System is split light | dark. Native radios give arrow keys. */
function ThemeControl({ id, def, value, fallback, set, describedBy, labelledBy }: ControlProps) {
  const choiceLabel = useChoiceLabel(def);
  const current = String(value ?? fallback);
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} className="grid grid-cols-2 gap-3 min-[520px]:grid-cols-4">
      {def.choices?.map(([v]) => (
        <label key={v} className="group flex cursor-pointer flex-col gap-1.5">
          <span
            className={cx(
              "relative aspect-[16/10] overflow-hidden rounded-md border shadow-xs transition-[border-color,box-shadow]",
              current === v ? "border-transparent ring-2 ring-accent" : "border-line group-hover:border-line-strong group-hover:shadow-sm",
              radioFocus,
            )}
          >
            <input type="radio" name={id} value={v} checked={current === v} onChange={() => set(def.key, v)} className="sr-only" />
            {v === "system" ? (
              <>
                <Mock c={MOCK.light} />
                <Mock c={MOCK.dark} className="[clip-path:inset(0_0_0_50%)]" />
              </>
            ) : (
              <Mock c={MOCK[v as keyof typeof MOCK]} />
            )}
            {current === v ? (
              <span className="absolute top-1.5 right-1.5 grid size-4 place-items-center rounded-full bg-accent text-accent-ink">
                <IconCheck size={12} />
              </span>
            ) : null}
          </span>
          <span className={cx("text-sm", current === v ? "font-medium text-ink" : "text-ink-2 group-hover:text-ink")}>{short(choiceLabel(v))}</span>
        </label>
      ))}
    </div>
  );
}

/** Accent: round swatches in each accent's colour, named by aria-label and a tooltip. */
function AccentControl({ id, def, value, fallback, set, describedBy, labelledBy }: ControlProps) {
  const choiceLabel = useChoiceLabel(def);
  const current = String(value ?? fallback);
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} className="flex flex-wrap gap-2.5">
      {def.choices?.map(([v]) => {
        const label = choiceLabel(v);
        const [bg, check] = SWATCH[v] ?? ["var(--accent)", "white"];
        return (
          <Tooltip key={v} content={label}>
            <label
              style={{ background: bg, "--sw": bg } as React.CSSProperties}
              className={cx(
                "grid size-6 cursor-pointer place-items-center rounded-full ring-offset-2 ring-offset-canvas transition-shadow",
                current === v ? "ring-2 ring-(color:--sw)" : "hover:ring-2 hover:ring-line-strong",
                radioFocus,
              )}
            >
              <input type="radio" name={id} value={v} aria-label={label} checked={current === v} onChange={() => set(def.key, v)} className="sr-only" />
              {current === v ? <IconCheck size={14} style={{ color: check }} /> : null}
            </label>
          </Tooltip>
        );
      })}
    </div>
  );
}

/** A few short options side by side, as one control. */
function SegmentedControl({ id, def, value, fallback, set, describedBy, labelledBy, order }: ControlProps & { order: string[] }) {
  const choiceLabel = useChoiceLabel(def);
  const current = String(value ?? fallback);
  const choices = [...(def.choices ?? [])].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} className="inline-flex max-w-full rounded-full bg-active p-0.5">
      {choices.map(([v]) => (
        <label
          key={v}
          className={cx(
            "flex h-7 min-w-0 cursor-pointer items-center truncate rounded-full px-3 text-sm transition-colors",
            current === v ? "bg-surface-raised font-medium text-ink shadow-sm" : "text-ink-2 hover:text-ink",
            radioFocus,
          )}
        >
          <input type="radio" name={id} value={v} checked={current === v} onChange={() => set(def.key, v)} className="sr-only" />
          {short(choiceLabel(v))}
        </label>
      ))}
    </div>
  );
}

/** Base font size: a slider with the value beside it. */
function SliderControl({ id, def, value, fallback, set, describedBy }: ControlProps) {
  const shown = typeof value === "number" ? value : Number(fallback);
  return (
    <div className="flex items-center gap-3">
      <input
        id={id}
        type="range"
        min={SIZE_MIN}
        max={SIZE_MAX}
        step={1}
        value={shown}
        aria-describedby={describedBy}
        aria-valuetext={`${shown} px`}
        onChange={(e) => set(def.key, Number(e.target.value))}
        className="h-8 w-full cursor-pointer accent-accent min-[640px]:w-40"
      />
      <span className="num w-11 shrink-0 text-right text-sm text-ink-2">{shown} px</span>
    </div>
  );
}

function ChoiceControl({ id, def, value, fallback, unsettable, workspaceScope, set, describedBy }: ControlProps) {
  const choiceLabel = useChoiceLabel(def);
  return (
    <select id={id} aria-describedby={describedBy} value={String(value ?? (unsettable ? "" : fallback))} onChange={(e) => set(def.key, e.target.value || undefined)} className={selectClass}>
      {unsettable ? <UnsetOption person={!workspaceScope} value={choiceLabel(String(fallback))} /> : null}
      {def.choices?.map(([v]) => (
        <option key={v} value={v}>
          {choiceLabel(v)}
        </option>
      ))}
    </select>
  );
}

/** On/off as a switch: a native checkbox (role="switch") drawn as a track and knob. */
function ToggleControl({ id, def, value, fallback, set, describedBy }: ControlProps) {
  const on = typeof value === "boolean" ? value : Boolean(fallback);
  return (
    <Switch
      id={id}
      aria-describedby={describedBy}
      checked={on}
      onChange={(e) => set(def.key, e.target.checked)}
    />
  );
}

function FamilyControl({ id, def, value, set, describedBy, global }: ControlProps & { global: string }) {
  const t = useTranslations("settings.editor");
  const ts = useTranslations("settings");
  const isGlobal = def.section === "global";
  const stored = typeof value === "string" ? value : undefined;
  const [customMode, setCustomMode] = useState(stored !== undefined && !isFamilyId(stored));
  const [text, setText] = useState(stored && !isFamilyId(stored) ? stored : "");
  const [error, setError] = useState("");
  const selected = customMode ? "custom" : (stored ?? (isGlobal ? DEFAULTS["global.fontFamily"] : ""));
  const tg = useTranslations("page.menu.fontGroup");
  // The five presets have messages; the other faces are proper names.
  const familyLabel = (v: string) => (v === "system" || v === "inter" || v === "switzer" || v === "serif" || v === "mono" ? ts(`families.${v}`) : isFamilyId(v) ? fontLabel(v) : v);
  const groupOf = (k: string) => (k === "system" || k === "switzer" ? "Sans" : k === "serif" ? "Serif" : k === "mono" ? "Mono" : (MORE_FONTS.find((f) => f.id === k)?.group ?? "Sans"));
  const inherited = def.section === "code" ? t("defaultMono") : t("inherited", { name: short(familyLabel(global)) });
  return (
    <div className="flex flex-col gap-1.5">
      <select
        id={id}
        aria-describedby={describedBy}
        value={selected}
        onChange={(e) => {
          const v = e.target.value;
          setError("");
          if (v === "custom") {
            setCustomMode(true);
            if (text) set(def.key, text);
            return;
          }
          setCustomMode(false);
          set(def.key, v || undefined);
        }}
        className={selectClass}
      >
        {isGlobal ? null : <option value="">{inherited}</option>}
        {(["Sans", "Serif", "Display", "Mono"] as const).map((g) => (
          <optgroup key={g} label={tg(g)}>
            {Object.keys(FAMILIES)
              .filter((k) => groupOf(k) === g)
              .map((k) => (
                <option key={k} value={k}>
                  {familyLabel(k)}
                </option>
              ))}
          </optgroup>
        ))}
        <option value="custom">{t("custom")}</option>
      </select>
      {customMode ? (
        <>
          <Input
            value={text}
            onChange={(e) => {
              const v = e.target.value;
              setText(v);
              const ok = allSettingsSchema.shape[def.key].safeParse(v.trim()).success;
              setError(ok || !v.trim() ? "" : t("badFamily"));
              if (ok) set(def.key, v.trim());
            }}
            placeholder={`"Fira Code", Menlo, monospace`}
            aria-label={t("customFamilyList", { title: ts(`titles.${def.key}`) })}
            aria-invalid={error ? true : undefined}
            spellCheck={false}
            className="min-[640px]:w-56"
          />
          {error ? <p className="text-sm text-danger-ink min-[640px]:w-56">{error}</p> : null}
        </>
      ) : null}
    </div>
  );
}

function NumberControl({ id, def, value, fallback: fb, set, describedBy }: ControlProps) {
  const t = useTranslations("settings.editor");
  const lh = def.kind === "lineHeight";
  const fallback = typeof fb === "number" ? fb : undefined;
  const shown = typeof value === "number" ? value : fallback;
  const [draft, setDraft] = useState(shown?.toString() ?? "");
  // Follow outside changes (Reset, JSON), but not while the draft already says the same number.
  useEffect(() => {
    setDraft((d) => (d !== "" && Number(d) === shown ? d : (shown?.toString() ?? "")));
  }, [shown]);
  const [min, max, step] = lh ? [LH_MIN, LH_MAX, 0.1] : def.kind === "number" ? [def.min ?? 0, def.max ?? 9999, 1] : [SIZE_MIN, SIZE_MAX, 1];
  const unit = def.unit === "days" ? t("days") : (def.unit ?? "px");
  const valid = (n: number) => Number.isFinite(n) && n >= min && n <= max && (lh || Number.isInteger(n));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div className="relative w-24" title={t("range", { min: String(min), max: String(max), unit: lh ? "" : ` ${unit}` })}>
      <Input
        id={id}
        type="number"
        inputMode={lh ? "decimal" : "numeric"}
        min={min}
        max={max}
        step={step}
        value={draft}
        placeholder={fallback === undefined ? t("auto") : String(fallback)}
        aria-describedby={describedBy}
        aria-invalid={draft !== "" && !valid(Number(draft)) ? true : undefined}
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          if (v === "") {
            if (fallback === undefined) set(def.key, undefined);
          } else if (valid(Number(v))) set(def.key, lh ? Math.round(Number(v) * 100) / 100 : Number(v));
        }}
        onBlur={() => setDraft(shown?.toString() ?? "")}
        className={cx("num [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none", !lh && "pr-8")}
      />
      {lh ? null : <span aria-hidden className="pointer-events-none absolute inset-y-0 right-2.5 flex items-center text-sm text-ink-3">{unit}</span>}
      </div>
      {def.key === "ui.sidebarWidth" ? <span className="basis-full text-xs text-ink-3">{t("orDragTheSidebar")}</span> : null}
    </div>
  );
}

/** Free text, checked against the setting's schema; saved once valid, cleared when emptied. */
function TextControl({ id, def, value, fallback, workspaceScope, set, describedBy }: ControlProps) {
  const t = useTranslations("settings.editor");
  const [draft, setDraft] = useState(typeof value === "string" ? value : "");
  const [error, setError] = useState("");
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        id={id}
        value={draft}
        placeholder={def.key === "general.timezone" ? t("followsTheWorkspace") : String(fallback ?? "") || t("none")}
        list={def.key === "general.timezone" ? "pbs-timezones" : undefined}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        spellCheck={false}
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          if (!v.trim()) return setError(""), set(def.key, undefined);
          const r = allSettingsSchema.shape[def.key].safeParse(v.trim());
          setError(r.success ? "" : (r.error.issues[0]?.message ?? t("checkTheValue")));
          if (r.success) set(def.key, v.trim());
        }}
        className="max-w-md"
      />
      {def.key === "general.timezone" && !workspaceScope ? <UseComputerZone current={draft.trim() || String(fallback ?? "Asia/Kolkata")} onUse={(zone) => (setDraft(zone), setError(""), set(def.key, zone))} /> : null}
      {def.key === "general.timezone" ? <datalist id="pbs-timezones">{Intl.supportedValuesOf("timeZone").map((z) => <option key={z} value={z} />)}</datalist> : null}
      {error ? <p className="text-sm text-danger-ink">{error}</p> : null}
    </div>
  );
}

/** A sample of each region, styled from the same variables the app uses. */
function Preview() {
  const t = useTranslations("settings.editor");
  const editorSize = "var(--fs-editor, calc(var(--fs-global, 14px) * 16 / 14))";
  return (
    <section id="preview" aria-labelledby="settings-preview" className="flex scroll-mt-10 flex-col gap-3 border-t border-line pt-6">
      <h2 id="settings-preview" className="text-md font-semibold text-ink">
        {t("preview")}
      </h2>
      <div className="flex flex-col gap-4 rounded-md border border-line bg-canvas p-4">
        <div
          style={{ fontFamily: "var(--font-sidebar, var(--font-global))", fontSize: "var(--fs-sidebar, var(--fs-global, 14px))" }}
          className="flex h-8 items-center gap-2 text-ink-2"
        >
          <IconPage size={15} className="text-ink-3" />
          {t("sidebarRowQ1Planning")}
        </div>
        <div className="flex flex-col gap-2 border-t border-line pt-4">
          <p
            style={{
              fontFamily: "var(--font-headings, var(--font-editor, var(--font-global)))",
              fontSize: `calc(var(--fs-headings, ${editorSize}) * 1.875)`,
              lineHeight: 1.2667,
              letterSpacing: "-0.02em",
            }}
            className="font-semibold text-ink"
          >
            {t("headingOne")}
          </p>
          <p
            style={{ fontFamily: "var(--font-editor, var(--font-global))", fontSize: editorSize, lineHeight: "var(--lh-editor, 1.625)" }}
            className="text-ink"
          >
            {t("bodyTextInThe")}
          </p>
        </div>
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="text-ink-3">
              <th className="border-b border-line py-1.5 font-normal">{t("name")}</th>
              <th className="border-b border-line py-1.5 font-normal">{t("status")}</th>
              <th className="border-b border-line py-1.5 text-right font-normal">{t("due")}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="border-b border-line py-2 text-ink">{t("launchPlan")}</td>
              <td className="border-b border-line py-2 text-ink-2">{t("inProgress")}</td>
              <td className="num border-b border-line py-2 text-right text-ink-2">{t("n14Dec")}</td>
            </tr>
          </tbody>
        </table>
        <pre
          style={{ fontFamily: `var(--font-code, ${MONO})`, fontSize: "var(--fs-code, calc(var(--fs-global, 14px) * 14 / 14))" }}
          className="overflow-x-auto rounded-sm bg-surface-sunken p-3 text-ink"
        >
          {"const total = rows.reduce((sum, r) => sum + r.amount, 0);"}
        </pre>
      </div>
    </section>
  );
}
