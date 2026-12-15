"use client";

/*
 * Settings, VS Code style: categories at the left, a search box, one row per setting with a
 * "Modified" marker and Reset, and a JSON view like settings.json. Two layers: "For me" (users.settings)
 * and "Workspace defaults" (workspaces.settings), which everyone inherits until they pick their own.
 * Changes preview at once by setting the CSS variables and data attributes on <html>, and save after a short pause.
 */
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
import { motion } from "motion/react";
import { useMotionTokens } from "@/lib/motion";
import { workspaceSettingsSchema } from "@/lib/workspace-settings";
import { saveSettings, saveWorkspaceSettings } from "@/server/settings-actions";
import { Button } from "@/components/ui/Button";
import { Input, Textarea, fieldClass } from "@/components/ui/Input";
import { Kbd } from "@/components/ui/Kbd";
import { Tooltip } from "@/components/ui/Tooltip";
import { IconCheck, IconChevronLeft, IconPage } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import Link from "next/link";
import { ORG_SECTIONS } from "./SettingsNav";

const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

/** Live preview: set every variable and data attribute on <html>; "initial" makes an unset section fall back to the global value. */
function applyPreview(s: Settings) {
  const vars = toCssVars(s);
  for (const k of ALL_VARS) document.documentElement.style.setProperty(k, vars[k] ?? "initial");
  for (const [attr, v] of Object.entries(toDataAttrs(s))) document.documentElement.setAttribute(attr, v);
}

const navRow =
  "relative isolate flex h-8 min-w-0 items-center rounded-sm px-2 text-sm text-ink-2 transition-colors hover:bg-hover hover:text-ink aria-[current=true]:font-medium aria-[current=true]:text-ink";
const navLabel = "flex h-8 items-center rounded-sm px-2 text-xs font-medium text-ink-3 transition-colors hover:bg-hover hover:text-ink";

const familyLabel = (v: string) => (isFamilyId(v) ? FAMILIES[v].label : v);
type SetFn = (key: SettingKey, value: string | number | boolean | undefined) => void;
type Scope = "me" | "workspace";

/** The Appearance group, in this order; the other theme keys sit under Advanced. */
const APPEARANCE_KEYS: SettingKey[] = ["ui.theme", "ui.accent", "ui.density", "ui.motion", "ui.sidebarWidth"];
const isSection = (s: string) => (SECTIONS as readonly string[]).includes(s);

/** Groups in display order; a setting lands in the first group that has it. ("appearance" is the whole editor's id, for the phone CSS.) */
const GROUPS: { anchor: string; heading: string; intro: string; has: (d: SettingDef) => boolean }[] = [
  { anchor: "theme", heading: "Appearance", intro: "", has: (d) => APPEARANCE_KEYS.includes(d.key) },
  { anchor: "typography", heading: "Typography", intro: "", has: (d) => d.section === "global" || d.key === "editor.lineHeight" },
  { anchor: "pages", heading: "Pages", intro: "Defaults for every page. A page’s own choice in its ⋯ menu wins.", has: (d) => d.section === "pages" },
  { anchor: "formats", heading: "Tables & formats", intro: "How tables show dates, times and amounts.", has: (d) => d.section === "formats" },
  { anchor: "notifications", heading: "Notifications", intro: "When people send you things or show you a page, and what the Send dialog starts with.", has: (d) => d.section === "notifications" },
  { anchor: "workspace-only", heading: "Workspace only", intro: "Time zone, history and embeds for the whole workspace.", has: (d) => d.section === "workspace" },
  { anchor: "advanced", heading: "Advanced", intro: "Lines, contrast and icons, and fonts section by section. A section inherits the global font until you change it.", has: (d) => d.section === "theme" || isSection(d.section) },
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

/** Swatch colours: the light-theme accent of each data-accent in globals.css (lightness 0.55, chroma 0.2 unless overridden). */
const SWATCH: Record<string, [bg: string, check: string]> = {
  blue: ["oklch(0.55 0.2 262)", "white"],
  indigo: ["oklch(0.55 0.2 277)", "white"],
  purple: ["oklch(0.55 0.2 300)", "white"],
  pink: ["oklch(0.55 0.2 355)", "white"],
  teal: ["oklch(0.55 0.11 195)", "white"],
  green: ["oklch(0.55 0.15 152)", "white"],
  amber: ["oklch(0.74 0.15 70)", "oklch(0.2 0.02 70)"],
  mono: ["var(--ink)", "var(--canvas)"],
};

export function SettingsEditor({ initial, workspace: initialWorkspace }: { initial: Settings; workspace: Settings }) {
  const [scope, setScope] = useState<Scope>("me");
  const [mine, setMine] = useState(initial);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [query, setQuery] = useState("");
  const [json, setJson] = useState<string | null>(null);
  const [jsonErrors, setJsonErrors] = useState<string[]>([]);
  const [status, setStatus] = useState<string>("");
  // The nav row last clicked (bg-active); the first group until then.
  const [active, setActive] = useState("theme");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const { move } = useMotionTokens();
  /** A category link; the active one's fill glides between links (layout spring; instant under reduced motion). */
  const navItem = (anchor: string, label: string) => (
    <a key={anchor} href={`#${anchor}`} aria-current={active === anchor ? "true" : undefined} onClick={() => setActive(anchor)} className={navRow}>
      {active === anchor ? <motion.span layoutId="settings-nav-pill" transition={move.layout} aria-hidden className="absolute inset-0 -z-10 rounded-sm bg-active" /> : null}
      <span className="truncate">{label}</span>
    </a>
  );

  // What a value falls back to when unset: built-in for the workspace, built-in + workspace for a person.
  const inherited = resolveSettings(DEFAULTS, workspace, null);
  const base = scope === "me" ? inherited : DEFAULTS;
  const settings = scope === "me" ? mine : workspace;

  const commit = (raw: Settings, delay = 400) => {
    const next = normalize(raw, base);
    if (scope === "me") setMine(next);
    else setWorkspace(next);
    applyPreview(scope === "me" ? resolveSettings(DEFAULTS, workspace, next) : resolveSettings(DEFAULTS, next, mine));
    setStatus("Saving…");
    clearTimeout(timer.current);
    const save = scope === "me" ? saveSettings : saveWorkspaceSettings;
    timer.current = setTimeout(async () => {
      const r = await save(next);
      setStatus(r.ok ? "Saved" : r.error);
    }, delay);
  };
  const set: SetFn = (key, value) => commit({ ...settings, [key]: value });

  const switchScope = (s: Scope) => {
    clearTimeout(timer.current);
    setScope(s);
    setJson(null);
    setJsonErrors([]);
    setStatus("");
  };

  const q = query.trim().toLowerCase();
  const visible = (scope === "me" ? PERSON_DEFS : WORKSPACE_DEFS).filter((d) => !q || `${d.title} ${d.key} ${d.description}`.toLowerCase().includes(q));
  const groups = GROUPS.map((g) => ({ ...g, defs: visible.filter((d) => GROUPS.find((x) => x.has(d)) === g).sort((a, b) => groupRank(a) - groupRank(b)) })).filter((g) => g.defs.length);
  const modifiedCount = Object.keys(settings).length;

  const saveJson = () => {
    const r = parseSettingsJson(json ?? "", scope === "me" ? settingsSchema : workspaceSettingsSchema, base);
    if (!r.ok) return setJsonErrors(r.errors);
    setJsonErrors([]);
    setJson(JSON.stringify(r.settings, null, 2));
    commit(r.settings, 0);
  };

  return (
    <div className="flex max-w-[calc(180px+42rem)] flex-col gap-6">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-title font-semibold">Settings</h1>
        {/* Phones: the categories are a list and each opens on its own (globals.css "Settings on phones"); this leads back. */}
        <a href="#" data-settings-back className="-mr-2 hidden h-11 items-center gap-1 rounded-sm px-2 text-sm text-ink-2 hover:bg-hover hover:text-ink">
          <IconChevronLeft size={16} /> All settings
        </a>
        <span className="flex items-center gap-1.5 text-sm text-ink-3 max-[767px]:hidden">
          Open with <Kbd>⌘,</Kbd>
        </span>
      </div>
      <div className="grid gap-6 min-[900px]:grid-cols-[156px_minmax(0,1fr)]">
        <nav aria-label="Settings categories" className="flex flex-col gap-px min-[900px]:sticky min-[900px]:top-10 min-[900px]:self-start">
          <a href="#appearance" className={navLabel}>
            {scope === "me" ? "For me" : "Workspace defaults"}
          </a>
          {[...groups.map((g) => [g.anchor, g.heading]), ["preview", "Preview"]].map(([anchor, label]) => navItem(anchor, label))}
          <a href="#workspace" className={cx(navLabel, "mt-4")}>
            Workspace
          </a>
          {[
            ["email", "Email"],
            ["sent-mail", "Sent mail"],
          ].map(([anchor, label]) => navItem(anchor, label))}
          {/* Settings ▸ Organisation: its own routes (src/app/(app)/settings/organisation). */}
          <Link href="/settings/organisation/general" className={cx(navLabel, "mt-4")}>
            Organisation
          </Link>
          {ORG_SECTIONS.map(([slug, label]) => (
            <Link key={slug} href={`/settings/organisation/${slug}`} className={navRow}>
              <span className="truncate">{label}</span>
            </Link>
          ))}
        </nav>

        <div id="appearance" className="flex max-w-2xl min-w-0 flex-col gap-6">
          <div role="tablist" aria-label="Which settings" className="flex gap-1 border-b border-line">
            {(
              [
                ["me", "For me"],
                ["workspace", "Workspace defaults"],
              ] as const
            ).map(([s, label]) => (
              <button
                key={s}
                type="button"
                role="tab"
                aria-selected={scope === s}
                onClick={() => switchScope(s)}
                className={cx(
                  "-mb-px h-9 rounded-t-sm border-b-2 px-2 text-sm font-medium transition-colors hover:bg-hover",
                  scope === s ? "border-accent text-ink" : "border-transparent text-ink-3 hover:text-ink",
                )}
              >
                {label}
              </button>
            ))}
          </div>
          {scope === "workspace" ? (
            <p className="-mt-3 text-sm text-ink-3">Everyone in the workspace starts with these. A person’s own setting wins over them, and a page or view’s own choice wins over both.</p>
          ) : null}
          <div className="flex flex-wrap items-center gap-2">
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder="Search settings"
              aria-label="Search settings"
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
              JSON
            </Button>
            <Button
              variant="ghost"
              disabled={!modifiedCount}
              onClick={() => {
                setJson(json === null ? null : "{}");
                setJsonErrors([]);
                commit({}, 0);
              }}
            >
              Reset all
            </Button>
          </div>
          <p aria-live="polite" className="-mt-4 min-h-[18px] text-sm text-ink-3">
            {status || (modifiedCount ? `${modifiedCount} modified` : scope === "me" ? "No settings of your own" : "All built-in defaults")}
          </p>

          {json !== null ? (
            <section aria-label="Settings JSON" className="flex flex-col gap-2 border-t border-line pt-6">
              <p className="text-sm text-ink-3">
                Like settings.json: only changed settings are listed. Families are inter, switzer, system, serif, mono, or a font-family list.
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
                aria-label="Settings JSON"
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
                  Save JSON
                </Button>
                <Button
                  variant="ghost"
                  onClick={() => {
                    setJsonErrors([]);
                    setJson(JSON.stringify(settings, null, 2));
                  }}
                >
                  Revert
                </Button>
              </div>
            </section>
          ) : (
            <>
              {groups.map((g) => {
                const intro = scope === "workspace" && g.anchor === "theme" ? "The workspace default for theme, accent and density. A person’s own choice wins." : g.intro;
                return (
                  <section key={`${scope}-${g.anchor}`} id={g.anchor} aria-labelledby={`settings-${g.anchor}`} className="flex scroll-mt-10 flex-col border-t border-line pt-6">
                    <h2 id={`settings-${g.anchor}`} className="text-md font-semibold text-ink">
                      {g.heading}
                    </h2>
                    {intro ? <p className="mt-0.5 text-sm text-ink-3">{intro}</p> : null}
                    <div className="mt-2 flex flex-col divide-y divide-line-faint">
                      {g.defs.map((d) => (
                        <Row
                          key={`${scope}-${d.key}`}
                          def={d}
                          settings={settings}
                          base={base}
                          fromWorkspace={scope === "me" && inherited[d.key] !== DEFAULTS[d.key as keyof typeof DEFAULTS]}
                          workspaceScope={scope === "workspace"}
                          set={set}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
              {!groups.length ? <p className="text-sm text-ink-3">No settings match “{query}”.</p> : null}
            </>
          )}

          <Preview />
        </div>
      </div>
    </div>
  );
}

function Row({
  def,
  settings,
  base,
  fromWorkspace,
  workspaceScope,
  set,
}: {
  def: SettingDef;
  settings: Settings;
  base: Settings;
  fromWorkspace: boolean;
  workspaceScope: boolean;
  set: SetFn;
}) {
  const id = useId();
  const value = settings[def.key];
  const modified = value !== undefined;
  const [prefix, name] = def.title.includes(": ") ? def.title.split(": ") : ["", def.title];
  const fallback = base[def.key];
  const control = { id, def, value, fallback, set, describedBy: `${id}-desc`, labelledBy: `${id}-label` };
  const shownFallback = def.choices?.find(([v]) => v === fallback)?.[1] ?? (typeof fallback === "boolean" ? (fallback ? "On" : "Off") : String(fallback));
  const segments = SEGMENTED[def.key];
  // Radio groups are named by aria-labelledby, so their title is a span rather than a <label for>.
  const group = def.key === "ui.theme" || def.key === "ui.accent" || !!segments;
  const stacked = def.key === "ui.theme" || def.kind === "text";
  const title = (
    <>
      {prefix ? <span className="font-normal text-ink-3">{prefix}: </span> : null}
      {name}
      {group && workspaceScope ? <span className="ml-2 text-xs font-normal text-ink-3">Workspace default</span> : null}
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
              <span className="text-xs text-ink-3">Modified</span>
              <button type="button" onClick={() => set(def.key, undefined)} className="-mx-1 rounded-xs px-1 text-xs font-medium text-accent hover:bg-hover">
                Reset
              </button>
            </>
          ) : null}
        </div>
        <p id={`${id}-desc`} className="text-sm text-ink-3">
          {def.description}
          {fromWorkspace ? <span className="text-ink-2"> Workspace default: {shownFallback}.</span> : null}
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
type ControlProps = { id: string; def: SettingDef; value: Value; fallback: Value; set: SetFn; describedBy: string; labelledBy: string };

const selectClass = cx(fieldClass, "h-8 w-full border-line-input px-2 text-base min-[640px]:w-56");
/** Focus ring for a visually hidden radio, drawn on the visible element that wraps it. */
const radioFocus = "has-focus-visible:outline-2 has-focus-visible:outline-offset-2 has-focus-visible:outline-(--accent-mark)";

/** Fixed colours for the theme cards, so each card shows its theme whatever the current one is. */
const MOCK = {
  light: { canvas: "oklch(1 0 0)", sidebar: "oklch(0.975 0.002 265)", line: "oklch(0.925 0.003 265)", title: "oklch(0.35 0.005 265)", bar: "oklch(0.88 0.004 265)" },
  dark: { canvas: "oklch(0.2 0.004 265)", sidebar: "oklch(0.18 0.004 265)", line: "oklch(0.28 0.005 265)", title: "oklch(0.85 0.004 265)", bar: "oklch(0.36 0.006 265)" },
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
  const current = String(value ?? fallback);
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} className="grid grid-cols-2 gap-3 min-[520px]:grid-cols-4">
      {def.choices?.map(([v, label]) => (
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
          <span className={cx("text-sm", current === v ? "font-medium text-ink" : "text-ink-2 group-hover:text-ink")}>{short(label)}</span>
        </label>
      ))}
    </div>
  );
}

/** Accent: round swatches in each accent's colour, named by aria-label and a tooltip. */
function AccentControl({ id, def, value, fallback, set, describedBy, labelledBy }: ControlProps) {
  const current = String(value ?? fallback);
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} className="flex flex-wrap gap-2.5">
      {def.choices?.map(([v, label]) => {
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
  const current = String(value ?? fallback);
  const choices = [...(def.choices ?? [])].sort(([a], [b]) => order.indexOf(a) - order.indexOf(b));
  return (
    <div role="radiogroup" aria-labelledby={labelledBy} aria-describedby={describedBy} className="inline-flex max-w-full rounded-sm bg-active p-0.5">
      {choices.map(([v, label]) => (
        <label
          key={v}
          className={cx(
            "flex h-7 min-w-0 cursor-pointer items-center truncate rounded-xs px-3 text-sm transition-colors",
            current === v ? "bg-surface-raised font-medium text-ink shadow-xs" : "text-ink-2 hover:text-ink",
            radioFocus,
          )}
        >
          <input type="radio" name={id} value={v} checked={current === v} onChange={() => set(def.key, v)} className="sr-only" />
          {short(label)}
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

function ChoiceControl({ id, def, value, fallback, set, describedBy }: ControlProps) {
  return (
    <select id={id} aria-describedby={describedBy} value={String(value ?? fallback)} onChange={(e) => set(def.key, e.target.value)} className={selectClass}>
      {def.choices?.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

/** On/off as a switch: a native checkbox (role="switch") drawn as a track and knob. */
function ToggleControl({ id, def, value, fallback, set, describedBy }: ControlProps) {
  const on = typeof value === "boolean" ? value : Boolean(fallback);
  return (
    <input
      id={id}
      type="checkbox"
      role="switch"
      aria-describedby={describedBy}
      checked={on}
      onChange={(e) => set(def.key, e.target.checked)}
      className="relative block h-5 w-8 shrink-0 cursor-pointer appearance-none rounded-full bg-line-strong transition-colors before:absolute before:top-0.5 before:left-0.5 before:size-4 before:rounded-full before:bg-white before:shadow-xs before:transition-transform checked:bg-accent checked:before:translate-x-3 hover:bg-line-input checked:hover:bg-accent-hover focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-(--accent-mark)"
    />
  );
}

function FamilyControl({ id, def, value, set, describedBy, global }: ControlProps & { global: string }) {
  const isGlobal = def.section === "global";
  const stored = typeof value === "string" ? value : undefined;
  const [customMode, setCustomMode] = useState(stored !== undefined && !isFamilyId(stored));
  const [text, setText] = useState(stored && !isFamilyId(stored) ? stored : "");
  const [error, setError] = useState("");
  const selected = customMode ? "custom" : (stored ?? (isGlobal ? DEFAULTS["global.fontFamily"] : ""));
  const inherited = def.section === "code" ? "Default (Mono)" : `Inherited (${familyLabel(global)})`;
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
        {Object.entries(FAMILIES).map(([k, f]) => (
          <option key={k} value={k}>
            {f.label}
          </option>
        ))}
        <option value="custom">Custom…</option>
      </select>
      {customMode ? (
        <>
          <Input
            value={text}
            onChange={(e) => {
              const v = e.target.value;
              setText(v);
              const ok = allSettingsSchema.shape[def.key].safeParse(v.trim()).success;
              setError(ok || !v.trim() ? "" : "Use only letters, digits, spaces, hyphens, commas and quotes.");
              if (ok) set(def.key, v.trim());
            }}
            placeholder={`"Fira Code", Menlo, monospace`}
            aria-label={`${def.title}, custom font-family list`}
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
  const lh = def.kind === "lineHeight";
  const fallback = typeof fb === "number" ? fb : undefined;
  const shown = typeof value === "number" ? value : fallback;
  const [draft, setDraft] = useState(shown?.toString() ?? "");
  // Follow outside changes (Reset, JSON), but not while the draft already says the same number.
  useEffect(() => {
    setDraft((d) => (d !== "" && Number(d) === shown ? d : (shown?.toString() ?? "")));
  }, [shown]);
  const [min, max, step] = lh ? [LH_MIN, LH_MAX, 0.1] : def.kind === "number" ? [def.min ?? 0, def.max ?? 9999, 1] : [SIZE_MIN, SIZE_MAX, 1];
  const valid = (n: number) => Number.isFinite(n) && n >= min && n <= max && (lh || Number.isInteger(n));
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 min-[640px]:max-w-56">
      <Input
        id={id}
        type="number"
        inputMode={lh ? "decimal" : "numeric"}
        min={min}
        max={max}
        step={step}
        value={draft}
        placeholder={fallback === undefined ? "Inherited" : undefined}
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
        className="num max-w-24"
      />
      <span className="text-sm text-ink-3">
        {lh ? `${min} to ${max}` : `${def.unit ?? "px"}, ${min} to ${max}`}
        {fallback === undefined && value === undefined ? " · inherited" : ""}
      </span>
      {def.key === "ui.sidebarWidth" ? <span className="basis-full text-xs text-ink-3">Or drag the sidebar edge to resize.</span> : null}
    </div>
  );
}

/** Free text, checked against the setting's schema; saved once valid, cleared when emptied. */
function TextControl({ id, def, value, fallback, set, describedBy }: ControlProps) {
  const [draft, setDraft] = useState(typeof value === "string" ? value : "");
  const [error, setError] = useState("");
  return (
    <div className="flex flex-col gap-1.5">
      <Input
        id={id}
        value={draft}
        placeholder={String(fallback ?? "") || "None"}
        aria-describedby={describedBy}
        aria-invalid={error ? true : undefined}
        spellCheck={false}
        onChange={(e) => {
          const v = e.target.value;
          setDraft(v);
          if (!v.trim()) return setError(""), set(def.key, undefined);
          const r = allSettingsSchema.shape[def.key].safeParse(v.trim());
          setError(r.success ? "" : (r.error.issues[0]?.message ?? "Check the value."));
          if (r.success) set(def.key, v.trim());
        }}
        className="max-w-md"
      />
      {error ? <p className="text-sm text-danger-ink">{error}</p> : null}
    </div>
  );
}

/** A sample of each region, styled from the same variables the app uses. */
function Preview() {
  const editorSize = "var(--fs-editor, calc(var(--fs-global, 14px) * 16 / 14))";
  return (
    <section id="preview" aria-labelledby="settings-preview" className="flex scroll-mt-10 flex-col gap-3 border-t border-line pt-6">
      <h2 id="settings-preview" className="text-md font-semibold text-ink">
        Preview
      </h2>
      <div className="flex flex-col gap-4 rounded-md border border-line bg-canvas p-4">
        <div
          style={{ fontFamily: "var(--font-sidebar, var(--font-global))", fontSize: "var(--fs-sidebar, var(--fs-global, 14px))" }}
          className="flex h-8 items-center gap-2 text-ink-2"
        >
          <IconPage size={15} className="text-ink-3" />
          Sidebar row · Q1 planning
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
            Heading one
          </p>
          <p
            style={{ fontFamily: "var(--font-editor, var(--font-global))", fontSize: editorSize, lineHeight: "var(--lh-editor, 1.625)" }}
            className="text-ink"
          >
            Body text in the page editor. The quick brown fox jumps over the lazy dog, and the figures 0123456789 line up.
          </p>
        </div>
        <table className="w-full border-collapse text-left">
          <thead>
            <tr className="text-ink-3">
              <th className="border-b border-line py-1.5 font-normal">Name</th>
              <th className="border-b border-line py-1.5 font-normal">Status</th>
              <th className="border-b border-line py-1.5 text-right font-normal">Due</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="border-b border-line py-2 text-ink">Launch plan</td>
              <td className="border-b border-line py-2 text-ink-2">In progress</td>
              <td className="num border-b border-line py-2 text-right text-ink-2">14 Dec</td>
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
