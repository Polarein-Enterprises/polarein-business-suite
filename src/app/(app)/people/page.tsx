import { asc, eq } from "drizzle-orm";
import { db, schema } from "@/server/db";
import { getCurrentUser } from "@/server/session";

export const metadata = { title: "People" };

/** Everyone in the organisation. Read-only until invites and roles arrive with 7.6. */
export default async function PeoplePage() {
  const me = await getCurrentUser();
  const people = await db
    .select({ id: schema.users.id, name: schema.users.name, email: schema.users.email, jobTitle: schema.users.jobTitle, employeeId: schema.users.employeeId, active: schema.users.active })
    .from(schema.users)
    .where(eq(schema.users.workspaceId, me.workspaceId))
    .orderBy(asc(schema.users.name));
  return (
    <div className="mx-auto flex max-w-3xl flex-col gap-6">
      <div className="flex items-baseline gap-3">
        <h1 className="text-title font-semibold">People</h1>
        <span className="num text-sm text-ink-3">{people.length}</span>
      </div>
      <table className="w-full text-left text-base">
        <thead className="text-sm text-ink-3">
          <tr className="border-b border-line">
            <th className="py-2 pr-4 font-normal">Name</th>
            <th className="py-2 pr-4 font-normal">Role</th>
            <th className="hidden py-2 pr-4 font-normal min-[768px]:table-cell">Email</th>
            <th className="hidden py-2 font-normal min-[768px]:table-cell">Employee ID</th>
          </tr>
        </thead>
        <tbody>
          {people.map((p) => (
            <tr key={p.id} className="border-b border-line">
              <td className="py-3 pr-4 text-ink">
                {p.name}
                {p.id === me.id ? <span className="ml-2 text-sm text-ink-3">You</span> : null}
                {!p.active ? <span className="ml-2 text-sm text-ink-3">Inactive</span> : null}
              </td>
              <td className="py-3 pr-4 text-ink-2">{p.jobTitle ?? "—"}</td>
              <td className="hidden py-3 pr-4 text-ink-2 min-[768px]:table-cell">{p.email}</td>
              <td className="num hidden py-3 text-ink-3 min-[768px]:table-cell">{p.employeeId ?? "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
