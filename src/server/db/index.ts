import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "./schema";

const globalForDb = globalThis as unknown as { sql?: ReturnType<typeof postgres> };
// One pool per process, reused across dev hot reloads.
const client = (globalForDb.sql ??= postgres(process.env.DATABASE_URL ?? "postgres://localhost:5432/pbs", { max: 10 }));

export const db = drizzle(client, { schema });
export { schema };
