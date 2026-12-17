/* 7.2.5: what a relation field can link besides a table's rows (docs/INSTRUCTIONS.md §15, 18 Dec 2026). */
export const OBJECT_KINDS = ["page", "table", "row", "dashboard", "meeting", "teamspace", "person"] as const;
export type ObjectKind = (typeof OBJECT_KINDS)[number];

export const KIND_LABEL: Record<ObjectKind, string> = { page: "Pages", table: "Tables", row: "Rows", dashboard: "Dashboards", meeting: "Meetings", teamspace: "Teamspaces", person: "People" };
export const KIND_ONE: Record<ObjectKind, string> = { page: "Page", table: "Table", row: "Row", dashboard: "Dashboard", meeting: "Meeting", teamspace: "Teamspace", person: "Person" };

/** Where a click on a chip goes. Pages, tables, rows and dashboards open at /p; meetings in Meetings. */
export const objectHref = (kind: ObjectKind | undefined, id: string) =>
  kind === "teamspace" ? `/t/${id}` : kind === "person" ? `/people/${id}` : kind === "meeting" ? `/meetings/${id}` : `/p/${id}`;

/** A page's object kind from its own kind and whether its parent is a table (then it is a row). */
export function pageObjectKind(kind: string, parentIsTable: boolean): ObjectKind | null {
  if (parentIsTable) return "row";
  if (kind === "page") return "page";
  if (kind === "database") return "table";
  if (kind === "dashboard") return "dashboard";
  if (kind === "meeting") return "meeting";
  return null; // synced blocks aren't pages to open
}

export const parseKinds = (v: unknown): ObjectKind[] => (Array.isArray(v) ? OBJECT_KINDS.filter((k) => v.includes(k)) : []);
