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
import { Button } from "@/components/ui/Button";
import { Input, Textarea, fieldClass } from "@/components/ui/Input";
import { Kbd } from "@/components/ui/Kbd";
import { IconPage } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";

const MONO = 'ui-monospace, "SF Mono", SFMono-Regular, Menlo, Consolas, monospace';

/** Live preview: set every variable and data attribute on <html>; "initial" makes an unset section fall back to the global value. */
function applyPreview(s: Settings) {
  const vars = toCssVars(s);
  for (const k of ALL_VARS) document.documentElement.style.setProperty(k, vars[k] ?? "initial");
  for (const [attr, v] of Object.entries(toDataAttrs(s))) document.documentElement.setAttribute(attr, v);
}

const familyLabel = (v: string) => (isFamilyId(v) ? FAMILIES[v].label : v);
type SetFn = (key: SettingKey, value: string | number | boolean | undefined) => void;
type Scope = "me" | "workspace";

/** Groups in display order: [section ids, anchor, heading, intro]. */
const GROUPS: [SettingDef["section"][], string, string, string][] = [
  [["global"], "global", "Global", ""],
  [["sidebar", "editor", "tables", "headings", "code", "ui"], "sections", "Sections", "Each section inherits the global setting until you change it."],
  [["theme"], "theme", "Theme and layout", "Reckon's look is the default. A view or page can still pick its own where noted."],
  [["pages"], "pages", "Pages", "Defaults for every page. A page’s own choice in its ⋯ menu wins."],
  [["formats"], "formats", "Dates and numbers", "How tables show dates, times and amounts."],
  [["notifications"], "notifications", "Notifications", "When people send you things or show you a page, and what the Send dialog starts with."],
  [["workspace"], "workspace-only", "Workspace only", "Time zone, history and embeds for the whole workspace."],
];

export function SettingsEditor({ initial, workspace: initialWorkspace }: { initial: Settings; workspace: Settings }) {
  const [scope, setScope] = useState<Scope>("me");
  const [mine, setMine] = useState(initial);
  const [workspace, setWorkspace] = useState(initialWorkspace);
  const [query, setQuery] = useState("");
  const [json, setJson] = useState<string | null>(null);
  const [jsonErrors, setJsonErrors] = useState<string[]>([]);
  const [status, setStatus] = useState<string>("");
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);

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
  const groups = GROUPS.map(([ids, anchor, heading, intro]) => ({ anchor, heading, intro, defs: visible.filter((d) => ids.includes(d.section)) })).filter((g) => g.defs.length);
  const modifiedCount = Object.keys(settings).length;

  const saveJson = () => {
    const r = parseSettingsJson(json ?? "", scope === "me" ? settingsSchema : workspaceSettingsSchema, base);
    if (!r.ok) return setJsonErrors(r.errors);
    setJsonErrors([]);
    setJson(JSON.stringify(r.settings, null, 2));
    commit(r.settings, 0);
  };

  return (
    <div className="flex max-w-5xl flex-col gap-6">
      <div className="flex items-baseline justify-between gap-3">
        <h1 className="text-title font-semibold">Settings</h1>
        <span className="flex items-center gap-1.5 text-sm text-ink-3 max-[767px]:hidden">
          Open with <Kbd>⌘,</Kbd>
        </span>
      </div>
      <div className="grid gap-8 min-[900px]:grid-cols-[148px_minmax(0,1fr)]">
        <nav aria-label="Settings categories" className="flex flex-col gap-0.5 text-base min-[900px]:sticky min-[900px]:top-10 min-[900px]:self-start">
          <a href="#appearance" aria-current="true" className="flex h-8 items-center font-semibold text-ink">
            {scope === "me" ? "For me" : "Workspace defaults"}
          </a>
          {groups.map((g) => (
            <a key={g.anchor} href={`#${g.anchor}`} className="flex h-8 items-center pl-3 text-ink-2 hover:text-ink">
              {g.heading}
            </a>
          ))}
          <a href="#preview" className="flex h-8 items-center pl-3 text-ink-2 hover:text-ink">
            Preview
          </a>
          <a href="#workspace" className="mt-2 flex h-8 items-center font-semibold text-ink-2 hover:text-ink">
            Workspace
          </a>
          {[
            ["#email", "Email"],
            ["#sent-mail", "Sent mail"],
          ].map(([href, label]) => (
            <a key={href} href={href} className="flex h-8 items-center pl-3 text-ink-2 hover:text-ink">
              {label}
            </a>
          ))}
        </nav>

        <div id="appearance" className="flex min-w-0 flex-col gap-6">
          <div role="tablist" aria-label="Which settings" className="flex gap-4 border-b border-line">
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
                className={cx("-mb-px h-9 border-b text-base", scope === s ? "border-ink font-semibold text-ink" : "border-transparent text-ink-2 hover:text-ink")}
              >
                {label}
              </button>
            ))}
          </div>
          {scope === "workspace" ? (
            <p className="-mt-3 text-sm text-ink-2">Everyone in the workspace starts with these. A person’s own setting wins over them, and a page or view’s own choice wins over both.</p>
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
            <section aria-label="Settings JSON" className="flex flex-col gap-2">
              <p className="text-sm text-ink-2">
                Like settings.json: only changed settings are listed. Families are switzer, system, inter, serif, mono, or a font-family list.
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
                <ul id="settings-json-errors" role="alert" className="flex flex-col gap-1 text-sm text-off-track-ink">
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
              {groups.map((g) => (
                <section key={`${scope}-${g.anchor}`} id={g.anchor} aria-labelledby={`settings-${g.anchor}`} className="flex flex-col">
                  <h2 id={`settings-${g.anchor}`} className={cx("text-md font-semibold", !g.intro && "pb-1")}>
                    {g.heading}
                  </h2>
                  {g.intro ? <p className="pb-1 text-sm text-ink-3">{g.intro}</p> : null}
                  {g.defs.map((d) => (
                    <Row key={`${scope}-${d.key}`} def={d} settings={settings} base={base} fromWorkspace={scope === "me" && inherited[d.key] !== DEFAULTS[d.key as keyof typeof DEFAULTS]} set={set} />
                  ))}
                </section>
              ))}
              {!groups.length ? <p className="text-base text-ink-3">No settings match “{query}”.</p> : null}
            </>
          )}

          <Preview />
        </div>
      </div>
    </div>
  );
}

function Row({ def, settings, base, fromWorkspace, set }: { def: SettingDef; settings: Settings; base: Settings; fromWorkspace: boolean; set: SetFn }) {
  const id = useId();
  const value = settings[def.key];
  const modified = value !== undefined;
  const [prefix, name] = def.title.includes(": ") ? def.title.split(": ") : ["", def.title];
  const fallback = base[def.key];
  const control = { id, def, value, fallback, set, describedBy: `${id}-desc` };
  const shownFallback = def.choices?.find(([v]) => v === fallback)?.[1] ?? (typeof fallback === "boolean" ? (fallback ? "On" : "Off") : String(fallback));
  return (
    <div className={cx("flex flex-col gap-1 border-l py-3 pl-4", modified ? "border-ink" : "border-transparent")}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <label htmlFor={id} className="text-base text-ink">
          {prefix ? <span className="text-ink-2">{prefix}: </span> : null}
          <span className="font-semibold">{name}</span>
        </label>
        {modified ? (
          <>
            <span className="text-xs text-ink-3">Modified</span>
            <button
              type="button"
              onClick={() => set(def.key, undefined)}
              className="text-sm text-ink-2 underline decoration-line-input decoration-1 underline-offset-[3px] hover:text-ink"
            >
              Reset
            </button>
          </>
        ) : null}
      </div>
      <p id={`${id}-desc`} className="text-sm text-ink-2">
        {def.description}
        {fromWorkspace ? <span className="text-ink-3"> Workspace default: {shownFallback}.</span> : null}
      </p>
      <div className="mt-1">
        {def.kind === "family" ? (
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
type ControlProps = { id: string; def: SettingDef; value: Value; fallback: Value; set: SetFn; describedBy: string };

function ChoiceControl({ id, def, value, fallback, set, describedBy }: ControlProps) {
  return (
    <select
      id={id}
      aria-describedby={describedBy}
      value={String(value ?? fallback)}
      onChange={(e) => set(def.key, e.target.value)}
      className={cx(fieldClass, "h-8 max-w-64 border-line-input px-2 text-base")}
    >
      {def.choices?.map(([v, label]) => (
        <option key={v} value={v}>
          {label}
        </option>
      ))}
    </select>
  );
}

function ToggleControl({ id, def, value, fallback, set, describedBy }: ControlProps) {
  const on = typeof value === "boolean" ? value : Boolean(fallback);
  return (
    <label className="flex w-fit items-center gap-2 text-base text-ink-2">
      <input id={id} type="checkbox" aria-describedby={describedBy} checked={on} onChange={(e) => set(def.key, e.target.checked)} className="size-4 accent-[var(--color-ink)]" />
      {on ? "On" : "Off"}
    </label>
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
        className={cx(fieldClass, "h-8 max-w-64 border-line-input px-2 text-base")}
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
            className="max-w-md"
          />
          {error ? <p className="text-sm text-off-track-ink">{error}</p> : null}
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
    <div className="flex items-center gap-3">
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
        className="num max-w-28"
      />
      <span className="text-sm text-ink-3">
        {lh ? `${min} to ${max}` : `${def.unit ?? "px"}, ${min} to ${max}`}
        {fallback === undefined && value === undefined ? " · inherited" : ""}
      </span>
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
      {error ? <p className="text-sm text-off-track-ink">{error}</p> : null}
    </div>
  );
}

/** A sample of each region, styled from the same variables the app uses. */
function Preview() {
  const editorSize = "var(--fs-editor, calc(var(--fs-global, 14px) * 16 / 14))";
  return (
    <section id="preview" aria-labelledby="settings-preview" className="flex flex-col gap-2">
      <h2 id="settings-preview" className="text-md font-semibold">
        Preview
      </h2>
      <div className="flex flex-col gap-4 rounded-md border border-line p-4">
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
          className="overflow-x-auto rounded-md border border-line p-3 text-ink"
        >
          {"const total = rows.reduce((sum, r) => sum + r.amount, 0);"}
        </pre>
      </div>
    </section>
  );
}
