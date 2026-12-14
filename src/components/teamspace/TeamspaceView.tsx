"use client";

/* Interactive parts of the teamspace overview (/t/[id]): edit dialog, team, resources, page tree. */
import { useRouter } from "next/navigation";
import { useId, useMemo, useState, useTransition, type FormEvent, type ReactNode } from "react";
import { addResource, addTeamspaceMember, removeResource, removeTeamspaceMember, updateTeamspace } from "@/server/actions";
import type { TeamspaceOverview } from "@/server/pages";
import { ExpansionProvider, HomeSection } from "@/components/shell/PageTree";
import { Button, IconButton } from "@/components/ui/Button";
import { Dialog } from "@/components/ui/Dialog";
import { Field, Input, Textarea, fieldClass } from "@/components/ui/Input";
import { IconClose, IconLink, IconPlus } from "@/components/ui/icons";
import { cx } from "@/components/ui/cx";
import { TeamspaceDropTarget } from "@/components/people/TeamspaceDropTarget";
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
        iconEmoji: s("icon").trim() || null,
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
        <div className="grid grid-cols-[minmax(0,1fr)_80px] gap-3">
          <Field label="Name">{(p) => <Input {...p} name="name" defaultValue={ts.name} maxLength={60} required />}</Field>
          <Field label="Icon">{(p) => <Input {...p} name="icon" defaultValue={ts.iconEmoji ?? ""} maxLength={16} />}</Field>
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

export function TeamMembers({
  teamspaceId,
  teamspaceName,
  meId,
  members,
  candidates,
}: {
  teamspaceId: string;
  teamspaceName: string;
  meId: string;
  members: TeamspaceOverview["members"];
  candidates: TeamspaceOverview["candidates"];
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();
  const remove = (userId: string) =>
    start(async () => {
      const r = await removeTeamspaceMember(teamspaceId, userId);
      setError(r.ok ? undefined : r.error);
      if (r.ok && userId === meId) router.push("/");
    });
  // Drop people dragged from a MemberList here to add them.
  return (
    <TeamspaceDropTarget teamspaceId={teamspaceId} name={teamspaceName}>
      <Section
        title="Team"
        action={
          <Dialog
            open={open}
            onOpenChange={setOpen}
            trigger={
              <Button size="sm" variant="ghost" icon={<IconPlus size={14} />}>
                Add people
              </Button>
            }
            title="Add people"
            description="People in the workspace who aren't in this teamspace yet."
          >
            {candidates.length ? (
              <ul className="flex flex-col">
                {candidates.map((p) => (
                  <li key={p.id} className="flex items-center gap-3 border-b border-line py-2.5">
                    <span className="flex min-w-0 flex-1 flex-col">
                      <span className="truncate text-base text-ink">{p.name}</span>
                      <span className="truncate text-sm text-ink-3">{p.jobTitle ?? p.email}</span>
                    </span>
                    <Button
                      size="sm"
                      aria-label={`Add ${p.name}`}
                      disabled={pending}
                      onClick={() =>
                        start(async () => {
                          const r = await addTeamspaceMember(teamspaceId, p.id);
                          setError(r.ok ? undefined : r.error);
                        })
                      }
                    >
                      Add
                    </Button>
                  </li>
                ))}
              </ul>
            ) : (
              <p className="text-base text-ink-3">Everyone in the workspace is already here.</p>
            )}
          </Dialog>
        }
      >
        <ul className="flex flex-col">
          {members.map((m) => (
            <li key={m.userId} className="flex items-center gap-3 border-b border-line py-2.5">
              <span className="flex min-w-0 flex-1 flex-col">
                <span className="truncate text-base text-ink">
                  {m.name}
                  {m.userId === meId ? <span className="ml-2 text-sm text-ink-3">You</span> : null}
                </span>
                <span className="truncate text-sm text-ink-2">{[m.jobTitle, m.role === "owner" ? "Owner" : null].filter(Boolean).join(" · ") || "Member"}</span>
                <span className="truncate text-xs text-ink-3">{m.email}</span>
              </span>
              <IconButton label={`Remove ${m.name}`} icon={<IconClose size={14} />} size="sm" disabled={pending} onClick={() => remove(m.userId)} />
            </li>
          ))}
        </ul>
        {error ? (
          <p role="alert" className="text-sm text-off-track-ink">
            {error}
          </p>
        ) : null}
      </Section>
    </TeamspaceDropTarget>
  );
}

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
export function TeamspacePages({ ts, rows }: { ts: Pick<Ts, "id" | "name" | "iconEmoji">; rows: TeamspaceOverview["pages"] }) {
  const roots = useMemo(() => buildTrees(rows).get(`ts:${ts.id}`) ?? [], [rows, ts.id]);
  return (
    <ExpansionProvider storageKey={`pbs.teamspace.${ts.id}.expanded`}>
      <HomeSection label={ts.name} icon={ts.iconEmoji} teamspaceId={ts.id} roots={roots} />
    </ExpansionProvider>
  );
}
