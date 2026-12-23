"use server";

import { z } from "zod";
import { cantOpenRow } from "./row-assign";
import { getCurrentUser } from "./session";

/** TB-2 logic 9: of the people just added to a row, those who can't open it. Empty unless I may share the row. */
export async function peopleWhoCantOpen(rowId: string, userIds: string[]) {
  const user = await getCurrentUser();
  return cantOpenRow(user, z.uuid().parse(rowId), z.array(z.uuid()).max(50).parse(userIds));
}
