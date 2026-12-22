import { sql } from "drizzle-orm";
import { schema } from "./db";
import type { CurrentUser } from "./session";

/** Guests see other people's names but not their emails (spec item 13); their own stays. Not server-only, so meetings code and its tests can use it. */
export const emailFor = (user: Pick<CurrentUser, "id" | "role">) => (user.role === "guest" ? sql<string>`case when ${schema.users.id} = ${user.id} then ${schema.users.email} else '' end` : schema.users.email);
