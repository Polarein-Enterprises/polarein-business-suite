/* POST /api/databases/<id>/reckon: the Reckon report of one table, for the person asking (src/modules/reckon). A route and not a server action: a browser sends those one at a time, so a long report would hold up saving a cell. */
export { POST } from "@/modules/reckon/route";
