/* 7.8 GP-3: the little the wizard screens decide themselves. Pure. */
import { firmDraftSchema, prevStep, type FirmDraft, type SetupStep } from "@/lib/setup/steps";

/** The step Back returns to. Steps before the owner's claim can't be reopened after it, so "email" has none. */
export const backStep = (s: SetupStep) => (s === "email" ? null : prevStep(s));

/** The first step's fields the server would refuse. */
export function firmErrors(values: FirmDraft, languages: readonly string[]): Set<string> {
  const r = firmDraftSchema(languages).safeParse(values);
  return new Set(r.success ? [] : r.error.issues.map((i) => String(i.path[0])));
}
