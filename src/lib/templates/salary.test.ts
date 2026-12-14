/* The salary template's checked values (workspace-plan §2.1, cases A–D), evaluated through the 1B formula engine. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { Prop, Row } from "../props/types";
import { compileAll, computeRow, type EngineCtx } from "../../server/table-engine";
import { SALARY_PROPS, SALARY_TEMPLATE } from "./salary";

const props = compileAll(SALARY_PROPS.map((p) => ({ ...p, options: p.options ?? [], config: p.config ?? {}, description: p.description ?? null }))) as Prop[];
const ctx: EngineCtx = { people: new Map(), now: new Date("2026-12-14T10:00:00Z") };

function run(values: Record<string, unknown>) {
  const row: Row = { id: "r1", title: "", props: values, computed: {}, meta: { createdAt: "2026-12-14T00:00:00Z", createdBy: "u", editedAt: null, editedBy: null, number: 1 } };
  return computeRow(row, props, ctx);
}

test("every salary formula compiles", () => {
  for (const p of props.filter((x) => x.type === "formula")) assert.equal(p.config.formula?.error, null, `${p.name}: ${p.config.formula?.error}`);
  assert.equal(props.find((p) => p.id === "gross")!.config.formula!.type, "number");
});

test("case A: Karnataka, Dec 2026", () => {
  const c = run({ basic: 50_000, hra: 20_000, special: 10_000, ptState: "karnataka", month: "2026-12-01" });
  assert.deepEqual(
    { gross: c.gross, pf: c.pf, esi: c.esi, pt: c.pt, tds: c.tds, net: c.net, ctc: c.ctc, days: c.days },
    { gross: 80_000, pf: 1_800, esi: 0, pt: 200, tds: 0, net: 78_000, ctc: 81_800, days: 31 },
  );
});

test("case B: TDS above the rebate", () => {
  const c = run({ basic: 100_000, hra: 40_000, special: 20_000, ptState: "karnataka", month: "2026-12-01" });
  assert.deepEqual({ gross: c.gross, tds: c.tds, net: c.net }, { gross: 160_000, tds: 14_647, net: 143_353 });
});

test("case C: ESI and Maharashtra February PT", () => {
  const c = run({ basic: 12_000, hra: 4_000, special: 2_000, ptState: "maharashtra", month: "2027-02-01" });
  assert.deepEqual(
    { gross: c.gross, pf: c.pf, esi: c.esi, employerEsi: c.employerEsi, pt: c.pt, net: c.net },
    { gross: 18_000, pf: 1_440, esi: 135, employerEsi: 585, pt: 300, net: 16_125 },
  );
});

test("case D: loss of pay in November", () => {
  const c = run({ basic: 30_000, lop: 3, month: "2026-11-01" });
  assert.deepEqual({ gross: c.gross, pf: c.pf }, { gross: 27_000, pf: 1_800 });
});

test("TDS override wins over the estimate", () => {
  const c = run({ basic: 100_000, hra: 40_000, special: 20_000, month: "2026-12-01", tdsOverride: 10_000 });
  assert.equal(c.tds, 10_000);
  // 0 is a real override (forces no TDS), unlike an empty cell.
  const zero = run({ basic: 100_000, hra: 40_000, special: 20_000, month: "2026-12-01", tdsOverride: 0 });
  assert.deepEqual({ tds: zero.tds, net: zero.net }, { tds: 0, net: 160_000 - 1_800 });
  assert.equal(run({ basic: 100_000, hra: 40_000, special: 20_000, month: "2026-12-01" }).tds, 14_647);
});

test("87A marginal relief caps tax just above the ₹12L taxable threshold", () => {
  // Gross 1,07,000/mo -> 12,84,000/yr - 75,000 std ded = 12,09,000 taxable.
  // Slab tax on 12.09L would be 61,350, but marginal relief caps base tax at (12,09,000 - 12,00,000) = 9,000.
  // Monthly TDS = round(9,000 * 1.04 / 12) = 780.
  const c = run({ basic: 107_000, month: "2026-12-01" });
  assert.equal(c.tdsEstimate, 780);
});

test("the template starts restricted, with its views and note", () => {
  assert.equal(SALARY_TEMPLATE.definition.restricted, true);
  assert.deepEqual(SALARY_TEMPLATE.definition.views!.map((v) => v.name), ["This month", "By month", "By person", "Status", "Net pay trend"]);
  assert.match(SALARY_TEMPLATE.definition.note!, /verify PF, ESI, PT and TDS with your CA/);
});
