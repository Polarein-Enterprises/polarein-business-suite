/*
 * Salary / Payroll table template (workspace-plan §2.1, package 1D). Indian payroll for one month per row:
 * Basic, HRA and Special in; Gross, PF, ESI, PT, TDS, Net and CTC computed by formulas (1B engine).
 * The table starts restricted (only its creator and teamspace owners can open it, D8).
 */
import type { NumberFormat, PropOption } from "../props/types";
import type { BuiltinTemplate, DefProp, DefView } from "../db-templates";

/*
 * ---- PAYROLL CONSTANTS: FY 2025-26 (Budget 2025, new tax regime) -------------------------------------------
 * A CA must confirm these for FY 2026-27 before anyone relies on them. They are written into the formulas
 * below when a table is created; a table made earlier keeps its own copy (edit its formulas to change it).
 */
export const PAYROLL = {
  /** EPF: 12% of PF wage, wage capped at ₹15,000 unless "PF on full basic" is ticked. */
  pfRate: 0.12,
  pfWageCap: 15_000,
  /** ESI applies when monthly gross is at most ₹21,000: employee 0.75%, employer 3.25%, rounded up. */
  esiGrossLimit: 21_000,
  esiEmployeeRate: 0.0075,
  esiEmployerRate: 0.0325,
  /** Professional tax, Karnataka: ₹200 a month from ₹25,000 gross. */
  ptKarnatakaFrom: 25_000,
  ptKarnataka: 200,
  /** Professional tax, Maharashtra: nil to ₹7,500, ₹175 to ₹10,000, then ₹200 (₹300 in February). */
  ptMaharashtraNilTo: 7_500,
  ptMaharashtraLowTo: 10_000,
  ptMaharashtraLow: 175,
  ptMaharashtra: 200,
  ptMaharashtraFeb: 300,
  /** TDS, new regime: standard deduction, 87A rebate (no tax up to ₹12 lakh taxable), slabs, 4% cess. */
  standardDeduction: 75_000,
  rebateUpTo: 1_200_000,
  cess: 0.04,
  /** [upper bound of the slab, rate]; the last slab has no upper bound. */
  slabs: [
    [400_000, 0],
    [800_000, 0.05],
    [1_200_000, 0.1],
    [1_600_000, 0.15],
    [2_000_000, 0.2],
    [2_400_000, 0.25],
    [Infinity, 0.3],
  ] as [number, number][],
} as const;
/* ---- end payroll constants ---------------------------------------------------------------------------------- */

const P = PAYROLL;

/** The new-regime slab tax on `taxable` as one nested ifs(), with each slab's base tax precomputed. */
function slabFormula(): string {
  const parts: string[] = [];
  let lower = 0;
  let base = 0;
  for (const [upper, rate] of P.slabs) {
    const expr = rate === 0 ? "0" : base ? `${base} + (taxable - ${lower}) * ${rate}` : `(taxable - ${lower}) * ${rate}`;
    if (upper === Infinity) parts.push(expr);
    else parts.push(`taxable <= ${upper}`, expr);
    base = Math.round(base + (upper - lower) * rate);
    lower = upper;
  }
  return `ifs(${parts.join(", ")})`;
}

/** Formula texts, by column id. Names in prop("…") are the column names below. */
export const SALARY_FORMULAS = {
  days: `if(empty(prop("Month")), 30, dateBetween(dateAdd(prop("Month"), 1, "months"), prop("Month"), "days"))`,
  gross: `round((prop("Basic") + prop("HRA") + prop("Special allowance")) * (1 - prop("LOP days") / prop("Days in month")) + prop("Bonus"))`,
  pfWage: `round(prop("Basic") * (1 - prop("LOP days") / prop("Days in month")))`,
  pf: `round(if(prop("PF on full basic"), prop("PF wage"), min(prop("PF wage"), ${P.pfWageCap})) * ${P.pfRate})`,
  employerPf: `round(if(prop("PF on full basic"), prop("PF wage"), min(prop("PF wage"), ${P.pfWageCap})) * ${P.pfRate})`,
  esi: `if(prop("Gross") <= ${P.esiGrossLimit}, ceil(prop("Gross") * ${P.esiEmployeeRate}), 0)`,
  employerEsi: `if(prop("Gross") <= ${P.esiGrossLimit}, ceil(prop("Gross") * ${P.esiEmployerRate}), 0)`,
  pt:
    `ifs(prop("PT state") == "Karnataka", if(prop("Gross") >= ${P.ptKarnatakaFrom}, ${P.ptKarnataka}, 0), ` +
    `prop("PT state") == "Maharashtra", ifs(prop("Gross") <= ${P.ptMaharashtraNilTo}, 0, prop("Gross") <= ${P.ptMaharashtraLowTo}, ${P.ptMaharashtraLow}, month(prop("Month")) == 2, ${P.ptMaharashtraFeb}, ${P.ptMaharashtra}), 0)`,
  tdsEstimate: `lets(taxable, prop("Gross") * 12 - ${P.standardDeduction}, slab, ${slabFormula()}, tax, if(taxable <= ${P.rebateUpTo}, 0, min(slab, taxable - ${P.rebateUpTo})), round(tax * ${1 + P.cess} / 12))`,
  // Not empty(): that is true for 0 too, and a CA must be able to force TDS to ₹0. An unset number formats as "".
  tds: `if(format(prop("TDS override")) == "", prop("TDS estimate"), prop("TDS override"))`,
  deductions: `prop("PF") + prop("ESI") + prop("PT") + prop("TDS") + prop("Other deductions")`,
  net: `prop("Gross") - prop("Total deductions")`,
  ctc: `prop("Gross") + prop("Employer PF") + prop("Employer ESI")`,
} as const;

const INR: NumberFormat = { kind: "currency", currency: "INR", decimals: 0, grouping: "indian" };
const rupees = (id: string, name: string): DefProp => ({ id, name, type: "number", config: { number: INR } });
const formula = (id: keyof typeof SALARY_FORMULAS, name: string, money = true, description?: string): DefProp => ({
  id,
  name,
  type: "formula",
  config: { formula: { text: SALARY_FORMULAS[id], ...(money ? { format: INR } : {}) } },
  ...(description ? { description } : {}),
});
const options = (list: [string, PropOption["color"], PropOption["group"]?][]): PropOption[] =>
  list.map(([name, color, group]) => ({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-"), name, color, ...(group ? { group } : {}) }));

export const SALARY_PROPS: DefProp[] = [
  { id: "title", name: "Name", type: "title" },
  { id: "employee", name: "Employee", type: "person", config: { person: { limit: 1 } } },
  { id: "month", name: "Month", type: "date", config: { date: { format: "month", time: "none", range: false } }, description: "The 1st of the month this row pays for." },
  { id: "status", name: "Status", type: "status", options: options([["Draft", "gray", "todo"], ["Approved", "blue", "in_progress"], ["Paid", "green", "complete"]]) },
  rupees("basic", "Basic"),
  rupees("hra", "HRA"),
  rupees("special", "Special allowance"),
  rupees("bonus", "Bonus"),
  { id: "lop", name: "LOP days", type: "number", config: { number: { kind: "number", decimals: 0 } }, description: "Days of loss of pay this month." },
  { id: "ptState", name: "PT state", type: "select", options: options([["Karnataka", "blue"], ["Maharashtra", "teal"], ["None", "gray"]]) },
  { id: "pfFull", name: "PF on full basic", type: "checkbox", description: `Unticked: PF is on basic capped at ₹${P.pfWageCap.toLocaleString("en-IN")}.` },
  rupees("otherDed", "Other deductions"),
  { ...rupees("tdsOverride", "TDS override"), description: "Leave empty to use the TDS estimate." },
  { id: "paidOn", name: "Paid on", type: "date", config: { date: { format: "full", time: "none", range: false } } },
  { id: "notes", name: "Notes", type: "text" },
  formula("days", "Days in month", false),
  formula("gross", "Gross"),
  formula("pfWage", "PF wage"),
  formula("pf", "PF", true, "Employee EPF. Estimate; verify with your CA."),
  formula("employerPf", "Employer PF"),
  formula("esi", "ESI", true, "Employee ESI. Estimate; verify with your CA."),
  formula("employerEsi", "Employer ESI"),
  formula("pt", "PT", true, "Professional tax. Estimate; verify with your CA."),
  formula("tdsEstimate", "TDS estimate", true, "New regime, FY 2025-26 slabs. Estimate; verify with your CA."),
  formula("tds", "TDS"),
  formula("deductions", "Total deductions"),
  formula("net", "Net pay"),
  formula("ctc", "CTC (month)"),
];

const MONEY_FORMULAS = ["gross", "pfWage", "pf", "employerPf", "esi", "employerEsi", "pt", "tdsEstimate", "tds", "deductions", "net", "ctc"];
const sums = { title: "count_all" as const, ...Object.fromEntries(MONEY_FORMULAS.map((id) => [id, "sum" as const])) };
const hide = (ids: string[]) => SALARY_PROPS.map((p) => ({ id: p.id, visible: !ids.includes(p.id) }));
const only = (ids: string[]) => SALARY_PROPS.map((p) => ({ id: p.id, visible: p.id === "title" || ids.includes(p.id) }));
const HIDDEN = ["days", "pfWage", "tdsEstimate", "tdsOverride", "employerPf", "employerEsi", "notes"];

export const SALARY_VIEWS: DefView[] = [
  {
    name: "This month",
    spec: {
      type: "table",
      filter: { op: "and", children: [{ propId: "month", op: "relative", value: { relative: "this_month" } }] },
      sorts: [{ propId: "employee", dir: "asc" }],
      calcs: sums,
      props: hide(HIDDEN),
      frozen: 2,
    },
  },
  {
    name: "By month",
    spec: { type: "table", group: { propId: "month", bucket: "month", order: "desc", hideEmpty: true, collapsed: [], collapseOlder: true }, calcs: sums, props: hide(HIDDEN) },
  },
  {
    name: "By person",
    spec: { type: "table", group: { propId: "employee", order: "asc", hideEmpty: false, collapsed: [] }, sorts: [{ propId: "month", dir: "desc" }], calcs: sums, props: hide(HIDDEN) },
  },
  { name: "Status", spec: { type: "board", group: { propId: "status", order: "manual", hideEmpty: false, collapsed: [] }, props: only(["employee", "month", "net"]) } },
  {
    name: "Net pay trend",
    spec: {
      type: "chart",
      chart: { kind: "bar", x: { propId: "month", bucket: "month" }, y: { fn: "sum", propId: "net" }, cumulative: false, omitZero: false, height: "m", labels: true, grid: true },
    },
  },
];

/** Payroll months (package 3C, §2.1): paired table rolling up each month's salary rows. */
export const PAYROLL_MONTHS_META = {
  title: "Payroll months",
  icon: "🗓️",
  note: "Restricted: only you and teamspace owners can open this. Totals roll up from Salary.",
  statusOptions: options([
    ["Draft", "gray", "todo"],
    ["Approved", "blue", "in_progress"],
    ["Paid", "green", "complete"],
  ]),
  inr: INR,
};

export const SALARY_NOTE = "Restricted: only you and teamspace owners can open this. Amounts are estimates; verify PF, ESI, PT and TDS with your CA.";

export const SALARY_TEMPLATE: BuiltinTemplate = {
  key: "salary",
  name: "Salary / Payroll",
  description: "Monthly pay with PF, ESI, PT and TDS; restricted",
  definition: { icon: "💰", props: SALARY_PROPS, views: SALARY_VIEWS, restricted: true, note: SALARY_NOTE },
};
