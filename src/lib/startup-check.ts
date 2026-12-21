/*
 * Refuses to start a production server (the Next app, server/collab.ts) with an unsafe configuration: the dev
 * autologin on, or a missing / short / placeholder APP_SECRET or COLLAB_SECRET. Runs at server start, never at build.
 * No "server-only" import: collab.ts and the node:tests load it.
 */
import { weakSecretReason } from "./secret-check";

export function productionConfigProblems(env: Record<string, string | undefined> = process.env): string[] {
  if (env.NODE_ENV !== "production") return [];
  const problems: string[] = [];
  // The local Docker run (PBS_PLAIN_HTTP=1, see session.ts devAutologin) may keep the autologin; any other production server may not.
  if (env.PBS_DEV_AUTOLOGIN === "1" && env.PBS_PLAIN_HTTP !== "1") problems.push("PBS_DEV_AUTOLOGIN=1 signs everyone in as one person and is for development only. Remove it.");
  for (const name of ["APP_SECRET", "COLLAB_SECRET"]) {
    const why = weakSecretReason(env[name]);
    if (why) problems.push(`${name} ${why}. Generate one with: openssl rand -hex 32`);
  }
  return problems;
}

export function assertProductionConfig(env: Record<string, string | undefined> = process.env) {
  const problems = productionConfigProblems(env);
  if (problems.length) throw new Error(`Unsafe production configuration:\n- ${problems.join("\n- ")}`);
}
