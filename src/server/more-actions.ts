"use server";

import { z } from "zod";
import { openBlockerIds } from "./more-types";
import { requirePage } from "./pages";
import { getCurrentUser } from "./session";
import { hiddenPropIds } from "./hidden-props";

/** The signed-in person, for cells that act as them (vote, verify, approve, sign). */
export async function whoAmI() {
  const u = await getCurrentUser();
  return { id: u.id, name: u.name };
}

/** Which of these rows a "Blocked by" cell links to are still open. Only rows the person can open are checked. */
export async function openBlockers(rowIds: string[]) {
  const user = await getCurrentUser();
  const ids = z.array(z.uuid()).max(200).parse(rowIds);
  const ok: string[] = [];
  for (const id of ids) {
    try {
      await requirePage(user, id, "view");
      ok.push(id);
    } catch {
      /* not viewable: not reported */
    }
  }
  return openBlockerIds(ok, await hiddenPropIds(user));
}
