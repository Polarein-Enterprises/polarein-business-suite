import assert from "node:assert/strict";
import { test } from "node:test";
import { offsetFrom, parseIcs, prop } from "./ics-parse";
import { vtimezone } from "./vtimezone";

const actual = (zone: string, at: number) => {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-GB", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" }).formatToParts(at).map((x) => [x.type, Number(x.value)]));
  return (Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute) - at) / 60_000;
};

test("the VTIMEZONE gives the zone's own offset all year, for years after the series starts", () => {
  for (const zone of ["Asia/Kolkata", "UTC", "Europe/Berlin", "Europe/London", "Europe/Dublin", "America/New_York", "America/Santiago", "Australia/Sydney", "Australia/Lord_Howe", "Asia/Kathmandu", "Africa/Casablanca", "America/Sao_Paulo"]) {
    const tz = parseIcs(["BEGIN:VCALENDAR", ...vtimezone(zone, 2026), "END:VCALENDAR", ""].join("\r\n")).children[0];
    assert.equal(prop(tz, "TZID")!.value, zone);
    for (let at = Date.UTC(2026, 0, 1); at < Date.UTC(2032, 0, 1); at += 3 * 86_400_000 + 3_600_000 * 7) assert.equal(offsetFrom(tz, at), actual(zone, at), `${zone} ${new Date(at).toISOString()}`);
  }
});
