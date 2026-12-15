"use client";

/* Settings ▸ Organisation ▸ Audit log (docs/org-settings-spec.md §2.4): read-only, newest first. Server: listAudit. */
import Link from "next/link";
import { useState, useTransition } from "react";
import { timeAgo } from "@/lib/teamspace";
import { listAudit, type AuditRow } from "@/server/security-actions";
import { Button } from "@/components/ui/Button";
import { cx } from "@/components/ui/cx";
import { selectClass } from "./autosave";

const LABELS: Record<string, string> = {
  "org.general": "Changed general settings",
  "org.company": "Changed company details",
  "org.billing": "Changed billing details",
  "org.member": "Changed a member",
  "org.invite": "Invited people",
  "org.team.create": "Created a team",
  "org.team.update": "Changed a team",
  "org.team.delete": "Deleted a team",
  "org.teamspace": "Changed a teamspace",
  "org.teamspace.default": "Changed a default teamspace",
  "org.security": "Changed security settings",
  "org.leave": "Left the organisation",
  "org.transfer": "Transferred ownership",
  "org.delete": "Scheduled the organisation for deletion",
  "org.delete.cancel": "Cancelled the deletion",
  "org.restore": "Restored the organisation",
  "email.settings": "Changed email settings",
  "workspace.settings": "Changed organisation defaults",
  "share.add": "Shared a page",
  "share.change": "Changed someone's access",
  "share.remove": "Removed someone's access",
  "access.restrict": "Restricted a page",
  "access.inherit": "Made a page inherit access",
  "link.create": "Created a public link",
  "link.change": "Changed a public link",
  "link.revoke": "Turned off a public link",
  "visitor.comment": "Visitor commented",
  "form.create": "Created a form",
  "form.update": "Changed a form",
  "form.delete": "Deleted a form",
  "form.submit": "Form response",
  "account.profile": "Changed account details",
  "account.photo": "Changed profile photo",
  "account.session.revoke": "Logged out a session",
  "table.export": "Exported a table",
  "table.import": "Imported into a table",
};
const label = (a: string) => LABELS[a] ?? a;
const th = "h-8 px-2 text-left text-xs font-medium text-ink-3";
const exact = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "medium" });

type Page = Awaited<ReturnType<typeof listAudit>>;

export function OrgAudit({ first, filters }: { first: Page; filters: { people: { id: string; name: string }[]; actions: string[] } }) {
  const [rows, setRows] = useState(first.rows);
  const [next, setNext] = useState(first.next);
  const [actorId, setActorId] = useState("");
  const [action, setAction] = useState("");
  const [error, setError] = useState<string>();
  const [pending, start] = useTransition();

  const load = (f: { actorId: string; action: string }, cursor: Page["next"], append: boolean) =>
    start(async () => {
      try {
        const r = await listAudit({ actorId: f.actorId || null, action: f.action || null, cursor });
        setRows((old) => (append ? [...old, ...r.rows] : r.rows));
        setNext(r.next);
        setError(undefined);
      } catch {
        setError("Couldn't load the log. Check your connection and try again.");
      }
    });
  const filter = (f: { actorId: string; action: string }) => {
    setActorId(f.actorId);
    setAction(f.action);
    load(f, null, false);
  };
  const filtered = Boolean(actorId || action);

  return (
    <div className="flex flex-col gap-4">
      <p className="text-sm text-ink-3">Changes to the organisation, sharing and public links, newest first. Only owners and admins see this.</p>
      <div className="flex flex-wrap gap-2">
        <select aria-label="Filter by person" value={actorId} onChange={(e) => filter({ actorId: e.target.value, action })} className={cx(selectClass, "w-auto")}>
          <option value="">Everyone</option>
          {filters.people.map((p) => (
            <option key={p.id} value={p.id}>
              {p.name}
            </option>
          ))}
        </select>
        <select aria-label="Filter by action" value={action} onChange={(e) => filter({ actorId, action: e.target.value })} className={cx(selectClass, "w-auto")}>
          <option value="">All actions</option>
          {filters.actions.map((a) => (
            <option key={a} value={a}>
              {label(a)}
            </option>
          ))}
        </select>
        {filtered ? (
          <Button variant="ghost" size="sm" onClick={() => filter({ actorId: "", action: "" })}>
            Clear filters
          </Button>
        ) : null}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger-ink">
          {error}
        </p>
      ) : null}

      {rows.length ? (
        <div className="overflow-x-auto">
          <table className="w-full min-w-[640px] border-collapse text-sm" aria-busy={pending || undefined}>
            <thead>
              <tr className="border-b border-line">
                <th scope="col" className={cx(th, "w-32")}>When</th>
                <th scope="col" className={cx(th, "w-40")}>Who</th>
                <th scope="col" className={th}>Action</th>
                <th scope="col" className={th}>Detail</th>
              </tr>
            </thead>
            <tbody>
              {rows.map((r) => (
                <Row key={r.id} r={r} />
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <p className="py-8 text-center text-sm text-ink-3">{filtered ? "Nothing matches these filters." : "Nothing recorded yet."}</p>
      )}
      {next ? (
        <div>
          <Button size="sm" disabled={pending} onClick={() => load({ actorId, action }, next, true)}>
            {pending ? "Loading…" : "Load more"}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

function Row({ r }: { r: AuditRow }) {
  const detail = Object.keys(r.detail).length ? JSON.stringify(r.detail, null, 2) : null;
  return (
    <tr className="border-b border-line-faint align-top">
      <td className="px-2 py-2 whitespace-nowrap text-ink-2">
        <time dateTime={r.at} title={exact(r.at)} suppressHydrationWarning>
          {timeAgo(new Date(r.at))}
        </time>
      </td>
      <td className="truncate px-2 py-2 text-ink">{r.actor ?? <span className="text-ink-3">{r.action === "visitor.comment" || r.action === "form.submit" ? "Visitor" : "Someone"}</span>}</td>
      <td className="px-2 py-2 text-ink">
        {label(r.action)}
        {r.page ? (
          <>
            {" · "}
            <Link href={`/p/${r.page.id}`} className="text-ink-2 underline decoration-line-strong underline-offset-2 hover:text-ink">
              {r.page.title}
            </Link>
          </>
        ) : null}
      </td>
      <td className="px-2 py-2">
        {detail ? (
          <details>
            <summary className="cursor-pointer text-ink-3 hover:text-ink">Show</summary>
            <pre className="mt-1 max-w-md overflow-x-auto rounded-sm bg-hover p-2 font-mono text-xs whitespace-pre-wrap break-all text-ink-2">{detail}</pre>
          </details>
        ) : (
          <span className="text-ink-3">–</span>
        )}
      </td>
    </tr>
  );
}
