"use client";

/* Interactive parts of the teamspace overview (/t/[id]): edit dialog, team, resources, page tree. */
import { useId, useMemo, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { addResource, removeResource, updateTeamspace } from "@/server/actions";
import type { TeamspaceOverview } from "@/server/pages";
import { ExpansionProvider, HomeSection, useTree } from "@/components/shell/PageTree";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Textarea, fieldClass } from "@/components/ui/Input";
import { IconClose, IconLink, IconPlus } from "@/components/ui/icons";
import { TeamspaceIcon } from "@/components/ui/TeamspaceIcon";
import { cx } from "@/components/ui/cx";
import { buildTrees } from "@/lib/tree";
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

const selectClass = cx(fieldClass, "border-line-input h-11 px-2.5 text-base min-[768px]:h-8");
const optional = <span className="text-xs font-normal text-ink-3">Optional</span>;

export function EditDetails({ ts }: { ts: Ts }) {
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const formId = useId();
  const submit = (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    const s = (k: string) => String(f.get(k) ?? "");
    start(async () => {
      const r = await updateTeamspace(ts.id, {
        name: s("name"),
        description: s("description"),
        project: s("project"),
        client: s("client"),
        scope: s("scope"),
        status: s("status") as Ts["status"],
        // Linked to Reckon: the field is disabled (not submitted), so leave the stored value alone.
        progress: ts.reckonProject ? undefined : s("progress").trim() === "" ? null : Number(s("progress")),
        reckonProject: s("reckonProject"),
        startDate: s("startDate") || null,
        targetDate: s("targetDate") || null,
        visibility: s("visibility") as Ts["visibility"],
        showProgress: f.get("showProgress") === "on",
      });
      if (!r.ok) return setError(r.error);
      setOpen(false);
    });
  };
  return (
    <Dialog
      open={open}
      onOpenChange={(o) => {
        setOpen(o);
        setError(undefined);
      }}
      trigger={<Button size="sm">Edit details</Button>}
      title="Edit details"
      footer={
        <>
          <Button variant="ghost" onClick={() => setOpen(false)}>
            Cancel
          </Button>
          <Button variant="primary" type="submit" form={formId} disabled={pending}>
            Save
          </Button>
        </>
      }
    >
      <form id={formId} onSubmit={submit} className="flex flex-col gap-4">
        {/* The icon is changed by clicking it in the header (TeamspaceIconEditor). */}
        <div className="grid gap-3">
          <Field label="Name">{(p) => <Input {...p} name="name" defaultValue={ts.name} maxLength={60} required />}</Field>
        </div>
        <Field label={<>Description {optional}</>}>{(p) => <Textarea {...p} name="description" defaultValue={ts.description ?? ""} maxLength={4000} />}</Field>
        <div className="grid gap-3 min-[480px]:grid-cols-2">
          <Field label={<>Project {optional}</>}>{(p) => <Input {...p} name="project" defaultValue={ts.project ?? ""} maxLength={200} />}</Field>
          <Field label={<>Client {optional}</>}>{(p) => <Input {...p} name="client" defaultValue={ts.client ?? ""} maxLength={200} />}</Field>
        </div>
        <Field label={<>Scope {optional}</>}>{(p) => <Textarea {...p} name="scope" defaultValue={ts.scope ?? ""} maxLength={4000} />}</Field>
        <Field label={<>Reckon project {optional}</>} hint="Project id or link. When set, progress comes live from Reckon.">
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
          <Field label={<>Progress, % {ts.reckonProject ? <span className="text-xs font-normal text-ink-3">From Reckon</span> : optional}</>}>
            {(p) => <Input {...p} name="progress" type="number" inputMode="numeric" min={0} max={100} step={1} defaultValue={ts.reckonProject ? "" : (ts.progress ?? "")} disabled={Boolean(ts.reckonProject)} placeholder={ts.reckonProject ? "From Reckon" : undefined} />}
          </Field>
          <Field label={<>Start date {optional}</>}>{(p) => <Input {...p} name="startDate" type="date" defaultValue={ts.startDate ?? ""} />}</Field>
          <Field label={<>Target date {optional}</>}>{(p) => <Input {...p} name="targetDate" type="date" defaultValue={ts.targetDate ?? ""} />}</Field>
        </div>
        <label className="flex h-7 items-center gap-2 text-base text-ink-2">
          <input type="checkbox" name="showProgress" defaultChecked={ts.showProgress} className="accent-[var(--ink)]" />
          Show progress bar
        </label>
        <fieldset className="flex flex-col gap-1.5">
          <legend className="mb-1.5 text-sm font-medium text-ink">Access</legend>
          {(["open", "closed", "private"] as const).map((v) => (
            <label key={v} className="flex h-7 items-center gap-2 text-base text-ink-2">
              <input type="radio" name="visibility" value={v} defaultChecked={ts.visibility === v} className="accent-[var(--ink)]" />
              {VISIBILITY_LABEL[v]}
            </label>
          ))}
        </fieldset>
        {error ? (
          <p role="alert" className="text-sm text-off-track-ink">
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
              <a href={r.url} target="_blank" rel="noopener noreferrer" className="flex min-w-0 flex-1 flex-col hover:text-ink">
                <span className="truncate text-base text-ink">{r.title}</span>
                <span className="truncate text-xs text-ink-3">{new URL(r.url).hostname}</span>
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
