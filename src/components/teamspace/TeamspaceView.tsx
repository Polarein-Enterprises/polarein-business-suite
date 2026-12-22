"use client";

/* Interactive parts of the teamspace overview (/t/[id]): edit dialog, team, resources, page tree. */
import { useId, useMemo, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { addResource, removeResource, updateTeamspace } from "@/server/actions";
import { setTaskTable } from "@/server/meeting-actions";
import { setTeamspaceMemberLevel } from "@/server/teamspace-join-actions";
import { LEVELS, LEVEL_LABEL } from "@/lib/access";
import type { TeamspaceOverview } from "@/server/pages";
import { ExpansionProvider, HomeSection, useTree } from "@/components/shell/PageTree";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Textarea, fieldClass, selectClass } from "@/components/ui/Input";
import { IconClose, IconLink, IconPlus } from "@/components/ui/icons";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { TeamspaceDriveFolder } from "@/components/drive/TeamspaceDriveFolder";
import { cx } from "@/components/ui/cx";
import { buildTrees } from "@/lib/tree";
import { safeHref } from "@/lib/safe-url";
import { STATUS_LABEL, VISIBILITY_LABEL } from "@/lib/teamspace";

type Ts = TeamspaceOverview["teamspace"];

/** A titled block of the overview, separated by a hairline. */
export function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  const id = useId();
  return (
    <section aria-labelledby={id} className="flex flex-col gap-3 border-t border-line pt-5">
      <div className="flex min-h-7 items-center justify-between gap-3">
        <h2 id={id} className="text-md font-semibold text-ink">
          {title}
        </h2>
        {action}
      </div>
      {children}
    </section>
  );
}


const optional = <span className="text-xs font-normal text-ink-3">Optional</span>;

const OWNERS_ONLY = "Only teamspace owners and organisation admins can change this.";

/**
 * `tables`: this teamspace's tables, for Progress source "From a table". `canSettings`: name, access and
 * default access (owners, admins, or a role with manage_teamspace_settings); `canManage`: the task table (owners and admins); members edit the rest.
 */
export function EditDetails({ ts, tables = [], canManage = true, canSettings = canManage, taskTable = null }: { ts: Ts; tables?: { id: string; title: string }[]; canManage?: boolean; canSettings?: boolean; taskTable?: { id: string; source: "mapped" | "detected" } | null }) {
  const [open, setOpen] = useState(false);
  const [source, setSource] = useState(ts.progressTable ?? "");
  // Which table meeting action items land in: the saved choice, else automatic ("" = a table named Tasks, if any).
  const [taskSel, setTaskSel] = useState(taskTable?.source === "mapped" ? taskTable.id : "");
  // 7.6 AC-3: the default access for members ("" = no cap, today's roles only).
  const [memberLevel, setMemberLevel] = useState<string>(ts.memberLevel ?? "");
  // Progress is typed by hand only when it comes from neither a table nor Reckon.
  const derived = source ? "From the table" : ts.reckonProject ? "From Reckon" : null;
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const formId = useId();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "");
    start(async () => {
      const r = await updateTeamspace(ts.id, {
        // Disabled fields aren't submitted: leave name and access alone for non-owners.
        name: canSettings ? s("name") : undefined,
        description: s("description"),
        project: s("project"),
        client: s("client"),
        scope: s("scope"),
        status: s("status") as Ts["status"],
        // From a table or Reckon: the field is disabled (not submitted), so leave the stored value alone.
        progress: derived ? undefined : s("progress").trim() === "" ? null : Number(s("progress")),
        reckonProject: s("reckonProject"),
        progressTable: source || null,
        startDate: s("startDate") || null,
        targetDate: s("targetDate") || null,
        visibility: canSettings ? (s("visibility") as Ts["visibility"]) : undefined,
        showProgress: f.get("showProgress") === "on",
      });
      if (!r.ok) return setError(r.error);
      if (canManage && taskSel !== (taskTable?.source === "mapped" ? taskTable.id : "")) {
        const t = await setTaskTable(ts.id, taskSel || null);
        if (!t.ok) return setError(t.error);
      }
      if (canSettings && memberLevel !== (ts.memberLevel ?? "")) {
        const t = await setTeamspaceMemberLevel(ts.id, memberLevel || null);
        if (!t.ok) return setError(t.error);
      }
      setOpen(false);
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setError(undefined);
        setSource(ts.progressTable ?? "");
        setTaskSel(taskTable?.source === "mapped" ? taskTable.id : "");
        setMemberLevel(ts.memberLevel ?? "");
      }}
      trigger={<Button size="sm">Edit details</Button>}
      title="Edit details"
      className="max-[767px]:[&_[aria-label=Close]]:size-11"
      footer={
        <>
          <Button variant="ghost" className="max-[767px]:h-11" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" className="max-[767px]:h-11" type="submit" form={formId} disabled={pending}>
            Save
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-4">
        {/* The icon is changed by clicking it in the header (TeamspaceIconEditor). */}
        <div className="grid gap-3">
          <Field label="Name" hint={canSettings ? undefined : OWNERS_ONLY}>{(p) => <Input {...p} name="name" defaultValue={ts.name} maxLength={60} required disabled={!canSettings} />}</Field>
        </div>
        <Field label={<>Description {optional}</>}>{(p) => <Textarea {...p} name="description" defaultValue={ts.description ?? ""} maxLength={4000} />}</Field>
        <div className="grid gap-3 min-[480px]:grid-cols-2">
          <Field label={<>Project {optional}</>}>{(p) => <Input {...p} name="project" defaultValue={ts.project ?? ""} maxLength={200} />}</Field>
          <Field label={<>Client {optional}</>}>{(p) => <Input {...p} name="client" defaultValue={ts.client ?? ""} maxLength={200} />}</Field>
        </div>
        <Field label={<>Scope {optional}</>}>{(p) => <Textarea {...p} name="scope" defaultValue={ts.scope ?? ""} maxLength={4000} />}</Field>
        <Field label="Progress source" hint={source ? "Done rows (status in the Complete group, cancelled left out) over all rows." : "Manual: type the % below."}>
          {(p) => (
            <select {...p} value={source} onChange={(e) => setSource(e.target.value)} className={selectClass}>
              <option value="">Manual</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  From a table: {t.title || "Untitled"}
                </option>
              ))}
            </select>
          )}
        </Field>
        <Field label={<>Reckon project {optional}</>} hint="Project id or link. When set (and no table is chosen), progress comes live from Reckon.">
          {(p) => <Input {...p} name="reckonProject" defaultValue={ts.reckonProject ?? ""} maxLength={300} />}
        </Field>
        <div className="grid gap-3 min-[480px]:grid-cols-2">
          <Field label="Status">
            {(p) => (
              <select {...p} name="status" defaultValue={ts.status} className={selectClass}>
                {Object.entries(STATUS_LABEL).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            )}
          </Field>
          <Field label={<>Progress, % {derived ? <span className="text-xs font-normal text-ink-3">{derived}</span> : optional}</>}>
            {(p) => <Input {...p} key={derived ?? "manual"} name="progress" type="number" inputMode="numeric" min={0} max={100} step={1} defaultValue={derived ? "" : (ts.progress ?? "")} disabled={Boolean(derived)} placeholder={derived ?? undefined} />}
          </Field>
          <Field label={<>Start date {optional}</>}>{(p) => <Input {...p} name="startDate" type="date" defaultValue={ts.startDate ?? ""} />}</Field>
          <Field label={<>Target date {optional}</>}>{(p) => <Input {...p} name="targetDate" type="date" defaultValue={ts.targetDate ?? ""} />}</Field>
        </div>
        <label className="flex h-7 items-center gap-2 text-base text-ink-2">
          <input type="checkbox" name="showProgress" defaultChecked={ts.showProgress} />
          Show progress bar
        </label>
        <Field label="Meeting tasks table" hint={canManage ? "Action items confirmed from a meeting become rows in this table. Automatic uses a table named Tasks." : OWNERS_ONLY}>
          {(p) => (
            <select {...p} value={taskSel} disabled={!canManage} onChange={(e) => setTaskSel(e.target.value)} className={selectClass}>
              <option value="">{taskTable?.source === "detected" ? `Automatic: ${tables.find((t) => t.id === taskTable.id)?.title || "Tasks"}` : "Automatic (a table named Tasks)"}</option>
              {tables.map((t) => (
                <option key={t.id} value={t.id}>
                  {t.title || "Untitled"}
                </option>
              ))}
            </select>
          )}
        </Field>
        {canSettings ? <TeamspaceDriveFolder teamspaceId={ts.id} name={ts.defaultDriveFolderName} /> : null}
        <fieldset className="flex flex-col gap-1.5" disabled={!canSettings}>
          <legend className="mb-1.5 text-sm font-medium text-ink">Access</legend>
          {(["open", "closed", "private"] as const).map((v) => (
            <label key={v} className="flex h-7 items-center gap-2 text-base text-ink-2">
              <input type="radio" name="visibility" value={v} defaultChecked={ts.visibility === v} />
              {VISIBILITY_LABEL[v]}
            </label>
          ))}
          {canSettings ? null : <p className="text-sm text-ink-3">{OWNERS_ONLY}</p>}
        </fieldset>
        {canSettings ? (
          <Field label="Default access for members">
            {(p) => (
              <select {...p} value={memberLevel} onChange={(e) => setMemberLevel(e.target.value)} className={selectClass}>
                <option value="">Member role as set</option>
                {LEVELS.filter((l) => l !== "full").map((l) => (
                  <option key={l} value={l}>
                    {LEVEL_LABEL[l]}
                  </option>
                ))}
              </select>
            )}
          </Field>
        ) : null}
        {error ? (
          <p role="alert" className="text-sm text-danger-ink">
            {error}
          </p>
        ) : null}
      </form>
    </Dialog>
  );
}

/* The Team section (drag people in and out, Add people panel) lives in its own file. */
export { TeamMembers } from "./TeamMembers";

export function Resources({ teamspaceId, resources }: { teamspaceId: string; resources: TeamspaceOverview["resources"] }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const formId = useId();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    start(async () => {
      const r = await addResource(teamspaceId, { title: String(f.get("title") ?? ""), url: String(f.get("url") ?? "").trim() });
      if (!r.ok) return setError(r.error);
      setOpen(false);
    });
  };
  return (
    <Section
      title="Resources"
      action={
        <Dialog
          open={open}
          onOpenChange={(o) => {
            setOpen(o);
            setError(undefined);
          }}
          trigger={
            <Button size="sm" variant="ghost" icon={<IconPlus size={14} />}>
              Add link
            </Button>
          }
          title="Add link"
          footer={
            <>
              <Button variant="ghost" onClick={() => setOpen(false)}>
                Cancel
              </Button>
              <Button variant="primary" type="submit" form={formId} disabled={pending}>
                Add
              </Button>
            </>
          }
        >
          <form id={formId} onSubmit={submit} className="flex flex-col gap-4">
            <Field label="Link" error={error}>
              {(p) => <Input {...p} name="url" type="url" placeholder="https://" required autoFocus />}
            </Field>
            <Field label={<>Title {optional}</>} hint="Leave empty to use the site name.">
              {(p) => <Input {...p} name="title" maxLength={200} />}
            </Field>
          </form>
        </Dialog>
      }
    >
      {resources.length ? (
        <ul className="flex flex-col">
          {resources.map((r) => (
            <li key={r.id} className="flex items-center gap-3 border-b border-line py-2.5">
              <IconLink size={15} className="shrink-0 text-ink-3" />
              <a href={safeHref(r.url)} target="_blank" rel="noopener noreferrer" className="group/link flex min-w-0 flex-1 flex-col rounded-xs">
                <span className="truncate text-base text-ink decoration-(--link-line) underline-offset-4 group-hover/link:underline">{r.title}</span>
                <span className="truncate text-xs text-ink-3">{URL.canParse(r.url) ? new URL(r.url).hostname : r.url}</span>
              </a>
              <IconButton
                label={`Remove ${r.title}`}
                icon={<IconClose size={14} />}
                size="sm"
                disabled={pending}
                onClick={() => start(async () => void (await removeResource(r.id)))}
              />
            </li>
          ))}
        </ul>
      ) : (
        <p className="text-base text-ink-3">No links yet.</p>
      )}
    </Section>
  );
}

/** The teamspace's page tree, the same rows as the sidebar but with its own open-row state. */
export function TeamspacePages({ ts, rows }: { ts: Pick<Ts, "id" | "name" | "iconEmoji" | "iconUrl" | "showProgress">; rows: TeamspaceOverview["pages"] }) {
  const roots = useMemo(() => buildTrees(rows).get(`ts:${ts.id}`) ?? [], [rows, ts.id]);
  // The sidebar's tree for this teamspace moves optimistically when a row is dropped; fall back to the page's rows.
  const { trees } = useTree();
  return (
    <ExpansionProvider storageKey={`pbs.teamspace.${ts.id}.expanded`}>
      <HomeSection label={ts.name} icon={ts.iconEmoji || ts.iconUrl ? <TeamspaceIcon emoji={ts.iconEmoji} url={ts.iconUrl} /> : null} teamspaceId={ts.id} roots={trees.has(`ts:${ts.id}`) ? undefined : roots} showProgress={ts.showProgress} />
    </ExpansionProvider>
  );
}
