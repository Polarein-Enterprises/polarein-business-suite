/* A helper (no tests of its own) for the platform-*.db.test.ts files: stubs what only Next has, and signs a chosen person in. */
import { createRequire } from "node:module";

const req = createRequire(`${process.cwd()}/src/server/x.ts`);
const stub = (id: string, exports: object) => {
  const f = id.startsWith(".") ? `${process.cwd()}/src/server/${id.slice(2)}.ts` : req.resolve(id);
  req.cache[f] = { id: f, filename: f, loaded: true, exports } as never;
};
export const me: { user: unknown } = { user: null };
stub("server-only", {});
stub("next/cache", { revalidatePath() {}, revalidateTag() {}, updateTag() {}, unstable_cache: <T,>(f: T) => f });
stub("./session", { getCurrentUser: async () => me.user, getSignedInUser: async () => me.user });
export const load = <T,>(m: string) => req(`${process.cwd()}/src/server/${m}.ts`) as T;
