import assert from "node:assert/strict";
import { test } from "node:test";
import {
  billingSchema,
  canManageOrg,
  cinError,
  companyIssues,
  companySchema,
  fyLabel,
  gstinCheckChar,
  gstinError,
  INDIAN_STATES,
  llpinError,
  orgDetailsSchema,
  orgMemberError,
  panError,
  pinError,
  readBilling,
  readOrg,
  tanError,
  udyamError,
} from "./org";

const gstin = (first14: string) => first14 + gstinCheckChar(first14);

test("GST state list: 36 states and UTs with the official codes", () => {
  assert.equal(INDIAN_STATES.length, 36);
  const m = new Map<string, string>(INDIAN_STATES);
  assert.equal(m.get("29"), "Karnataka");
  assert.equal(m.get("27"), "Maharashtra");
  assert.equal(m.get("07"), "Delhi");
  assert.equal(m.get("26"), "Dadra and Nagar Haveli and Daman and Diu");
  assert.equal(m.get("37"), "Andhra Pradesh");
  assert.equal(m.get("38"), "Ladakh");
});

test("GSTIN: format, state code and check character", () => {
  assert.equal(gstinError("27AAPFU0939F1ZV"), null);
  assert.equal(gstinError("29AAGCB7383J1Z4"), null);
  const g = gstin("29ABCDE1234F1Z");
  assert.equal(gstinError(g), null);
  assert.equal(gstinError(` ${g.toLowerCase().slice(0, 7)} ${g.slice(7)} `), null, "spaces and case are normalised");
  const wrong = g.slice(0, 14) + (g[14] === "A" ? "B" : "A");
  assert.match(gstinError(wrong)!, /last character/);
  assert.match(gstinError(gstin("99ABCDE1234F1Z"))!, /state code/);
  assert.match(gstinError("29ABCDE1234F1Y5")!, /15 characters/);
  assert.equal(gstinError(""), null);
});

test("PAN, TAN, CIN, LLPIN, Udyam and PIN formats", () => {
  assert.equal(panError("abcde1234f"), null);
  assert.ok(panError("ABCD1234F"));
  assert.equal(tanError("BLRA12345B"), null);
  assert.ok(tanError("BLR123456B"));
  assert.equal(cinError("U72900KA2019PTC123456"), null);
  assert.ok(cinError("U72900KA2019XYZ123456"));
  assert.equal(llpinError("AAB-1234"), null);
  assert.ok(llpinError("AAB1234"));
  assert.equal(udyamError("udyam-ka-03-0012345"), null);
  assert.ok(udyamError("UDYAM-KA-3-0012345"));
  assert.equal(pinError("560 001"), null);
  assert.ok(pinError("060001"));
  assert.ok(pinError("56001", "India"));
  assert.equal(pinError("SW1A 1AA", "United Kingdom"), null);
});

test("cross-checks: GSTIN contains the PAN, state matches, PAN holder fits the entity", () => {
  const g = gstin("27ABCCE1234F1Z");
  assert.equal(companyIssues({ taxId: g, pan: "ABCDE1234F" }).errors.taxId, "GSTIN doesn't contain this PAN.");
  assert.deepEqual(companyIssues({ taxId: g, pan: "ABCCE1234F", entityType: "private_limited", address: { state: "Maharashtra" } }), { errors: {}, warnings: {} });
  assert.match(companyIssues({ taxId: g, address: { state: "Karnataka" } }).warnings["address.state"]!, /Maharashtra/);
  assert.equal(companyIssues({ taxId: g, address: { state: "Karnataka", country: "Germany" } }).warnings["address.state"], undefined);
  assert.match(companyIssues({ pan: "ABCPE1234F", entityType: "private_limited" }).warnings.pan!, /C/);
  assert.match(companyIssues({ pan: "ABCCE1234F", entityType: "partnership" }).warnings.pan!, /F/);
  assert.match(companyIssues({ pan: "ABCFE1234F", entityType: "sole_proprietorship" }).warnings.pan!, /P/);
  assert.equal(companyIssues({ pan: "ABCFE1234F", entityType: "other" }).warnings.pan, undefined);
});

test("company schema: normalises, defaults India, blocks bad values with the field path", () => {
  const g = gstin("29ABCCE1234F1Z");
  const ok = companySchema.parse({ legalName: " Polarein ", entityType: "private_limited", taxId: g.toLowerCase(), pan: "abcce 1234f", tradeName: "", incorporatedOn: "2019-04-01", address: { state: "Karnataka", postalCode: "560 001" } });
  assert.equal(ok.taxId, g);
  assert.equal(ok.pan, "ABCCE1234F");
  assert.equal(ok.tradeName, undefined);
  assert.equal(ok.address?.country, "India");
  assert.equal(ok.address?.postalCode, "560001");
  const path = (input: unknown) => companySchema.safeParse(input).error?.issues.map((i) => i.path.join("."));
  assert.deepEqual(path({ taxId: g, pan: "ABCDE1234F" }), ["taxId"]);
  assert.deepEqual(path({ incorporatedOn: "2999-01-01" }), ["incorporatedOn"]);
  assert.deepEqual(path({ incorporatedOn: "2019-02-30" }), ["incorporatedOn"]);
  assert.deepEqual(path({ address: { state: "Bavaria" } }), ["address.state"]);
  assert.equal(companySchema.safeParse({ address: { state: "Bavaria", postalCode: "80331", country: "Germany" } }).success, true);
  assert.deepEqual(path({ entityType: "trust" }), ["entityType"]);
  assert.equal(companySchema.safeParse({ unknown: 1 }).success, false);
  assert.equal(billingSchema.safeParse({ taxId: "29ABCDE1234F1ZZ" }).success, gstinError("29ABCDE1234F1ZZ") === null);
  assert.equal(billingSchema.safeParse({ taxId: "29ABCDE1234F" }).success, false);
  assert.equal(billingSchema.parse({ taxId: g }).taxId, g);
  assert.equal(orgDetailsSchema.parse({ pan: "odd", entityType: "whatever", foundedYear: 2019 }).foundedYear, 2019, "stored data reads leniently");
});

test("fyLabel: April starts the year by default", () => {
  assert.equal(fyLabel(new Date(2027, 2, 31)), "FY 2026–27");
  assert.equal(fyLabel(new Date(2026, 3, 1)), "FY 2026–27");
  assert.equal(fyLabel(new Date(2026, 5, 1), 1), "FY 2026");
});

test("only owners and admins manage the organisation", () => {
  assert.equal(canManageOrg("owner"), true);
  assert.equal(canManageOrg("admin"), true);
  assert.equal(canManageOrg("member"), false);
  assert.equal(canManageOrg("guest"), false);
  assert.equal(canManageOrg(undefined), false);
});

test("member changes: last owner stays, admins can't touch owners, nobody removes themselves", () => {
  const base = { self: false, owners: 2 } as const;
  assert.match(orgMemberError({ ...base, actor: "member", target: "guest", change: "admin" })!, /owners and admins/);
  assert.equal(orgMemberError({ ...base, actor: "admin", target: "member", change: "admin" }), null);
  assert.match(orgMemberError({ ...base, actor: "admin", target: "member", change: "owner" })!, /Only owners/);
  assert.match(orgMemberError({ ...base, actor: "admin", target: "owner", change: "deactivate" })!, /Only owners/);
  assert.equal(orgMemberError({ ...base, actor: "owner", target: "owner", change: "admin" }), null);
  assert.match(orgMemberError({ actor: "owner", target: "owner", change: "member", self: true, owners: 1 })!, /at least one owner/);
  assert.match(orgMemberError({ actor: "owner", target: "owner", change: "remove", self: false, owners: 1 })!, /at least one owner/);
  assert.match(orgMemberError({ ...base, actor: "owner", target: "owner", change: "remove", self: true })!, /yourself/);
  assert.equal(orgMemberError({ ...base, actor: "admin", target: "member", change: "activate" }), null);
});

test("organisation details: blanks drop, bad values are refused, stored junk reads as empty", () => {
  const ok = orgDetailsSchema.parse({ legalName: "  Polarein Enterprises Pvt Ltd ", website: "", taxId: "29ABCDE1234F1Z5", foundedYear: 2019, workingDays: ["mon", "fri"], workStart: "09:30", workEnd: "18:30" });
  assert.equal(ok.legalName, "Polarein Enterprises Pvt Ltd");
  assert.equal(ok.website, undefined);
  assert.equal(orgDetailsSchema.safeParse({ website: "example" }).success, false);
  assert.equal(orgDetailsSchema.safeParse({ email: "nope" }).success, false);
  assert.equal(orgDetailsSchema.safeParse({ workStart: "18:00", workEnd: "09:00" }).success, false);
  assert.equal(orgDetailsSchema.safeParse({ logoUrl: "https://evil.example/x.png" }).success, false);
  assert.equal(orgDetailsSchema.safeParse({ unknown: 1 }).success, false);
  assert.deepEqual(readOrg({ org: { website: 42 } }), {});
  assert.deepEqual(readOrg(null), {});
  assert.equal(readBilling({ "org.billing": billingSchema.parse({ name: "Polarein", email: "billing@example.com" }) }).name, "Polarein");
});

test("stored settings read field by field: one bad value doesn't hide the rest", () => {
  const b = readBilling({ "org.billing": { name: "Polarein", taxId: "29ABCDE1234F1Z5X", sameAddress: false, address: { state: "Karnataka", postalCode: "560001" } } });
  assert.equal(b.name, "Polarein");
  assert.equal(b.taxId, undefined);
  assert.equal(b.sameAddress, false);
  assert.equal(b.address?.country, "India");
  assert.deepEqual(readBilling({ "org.billing": "junk" }), {});
  assert.deepEqual(readOrg({ org: { website: 42, legalName: "Polarein Enterprises" } }), { legalName: "Polarein Enterprises" });
  assert.equal(billingSchema.safeParse({ address: { postalCode: "56001" } }).success, false, "billing addresses are checked like the registered one");
});
