/*
 * 7.3 MT-3: a check between the model's answer and what is saved. Pure, no AI. The notes must not carry an owner, a
 * deadline or a figure nobody said, so each one is compared with the transcript and the typed notes:
 *  - a deadline is worked out again from the spoken words and the meeting's day; one with nothing behind it is dropped;
 *  - an owner who is no attendee, no speaker and named nowhere becomes nobody;
 *  - a figure found nowhere gets " (check the figure)".
 * Every rule gives way when it is not sure, so a right answer is never damaged. docs/meetings/NOTES-TEMPLATE.md, "The check".
 */
import type { parseNotes } from "./prompt";

export type Notes = ReturnType<typeof parseNotes>;
export type VerifyContext = {
  segments: { id: string; speaker: string; text: string }[];
  noteTexts: { text: string }[];
  attendees: string[];
  heldAt: Date;
  timeZone: string;
};
export type ChangeKind = "due_date" | "due_date_dropped" | "due_dropped" | "owner_dropped" | "figure";
export type Change = { kind: ChangeKind; before: string; after: string };

/* Text ---------------------------------------------------------------------------------------------------- */

/** Lower case, nukta dropped (हज़ार = हजार), Devanagari digits as 0-9. */
const clean = (s: string) =>
  s
    .normalize("NFC")
    .replace(/\u093c/g, "")
    .replace(/[०-९]/g, (d) => String(d.charCodeAt(0) - 0x966))
    .toLowerCase();
const toks = (s: string) => clean(s).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
/** A whole-word pattern; \b knows no Devanagari. A space in `src` stands for any white space. */
const W = (src: string) => new RegExp(`(?<![\\p{L}\\p{M}\\p{N}])(?:${src.replace(/ /g, "\\s+")})(?![\\p{L}\\p{M}\\p{N}])`, "gu");

/* Days ---------------------------------------------------------------------------------------------------- */

const pad = (n: number) => String(n).padStart(2, "0");
const iso = (y: number, m: number, d: number) => `${y}-${pad(m)}-${pad(d)}`;
const parts = (day: string) => day.split("-").map(Number) as [number, number, number];
const utc = (day: string) => Date.UTC(...(([y, m, d]) => [y, m - 1, d] as const)(parts(day)));
const addDays = (day: string, n: number) => new Date(utc(day) + n * 86_400_000).toISOString().slice(0, 10);
const weekdayOf = (day: string) => new Date(utc(day)).getUTCDay(); // 0 = Sunday
const valid = (y: number, m: number, d: number) => m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();

/** The meeting's calendar day where it was held: 23:30 IST on the 23rd is the 23rd, though it is 18:00 UTC. */
export function meetingDay(heldAt: Date, timeZone: string): string {
  const fmt = (tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(heldAt);
  let p: Intl.DateTimeFormatPart[];
  try {
    p = fmt(timeZone);
  } catch {
    p = fmt("UTC"); // an unknown zone name
  }
  const get = (t: string) => p.find((x) => x.type === t)!.value;
  return `${get("year")}-${get("month")}-${get("day")}`;
}

const MONTHS: [string, number][] = [
  ["jan(?:uary)?|जनवरी", 1], ["feb(?:ruary)?|फरवरी", 2], ["mar(?:ch)?|मार्च", 3], ["apr(?:il)?|अप्रैल", 4], ["may|मई", 5], ["june?|जून", 6],
  ["july?|जुलाई", 7], ["aug(?:ust)?|अगस्त", 8], ["sep(?:t|tember)?|सितंबर|सितम्बर", 9], ["oct(?:ober)?|अक्टूबर|अक्तूबर", 10], ["nov(?:ember)?|नवंबर|नवम्बर", 11], ["dec(?:ember)?|दिसंबर|दिसम्बर", 12],
];
const MON = MONTHS.map(([s]) => s).join("|");
const monthOf = (s: string) => MONTHS.find(([re]) => new RegExp(`^(?:${re})$`).test(s))?.[1] ?? 0;

// Sunday first, like Date#getUTCDay. English, Hindi in Latin letters, Devanagari, and English days as Hindi speech engines write them.
// "sat" and "sun" are left out: both are everyday Hindi words.
const DAYS = [
  "sunday|(?:ravi|it)[vw]aa?r|रविवार|इतवार|संडे",
  "monday|mon|som[vw]aa?r|सोमवार|मंडे",
  "tuesday|tues?|mangal[vw]aa?r|मंगलवार|ट्यूसडे",
  "wednesday|wed|budh[vw]aa?r|बुधवार|वेडनेसडे|वेनसडे",
  "thursday|thu(?:rs?)?|(?:guru|b[ri]+haspati|veer|vir)[vw]aa?r|गुरुवार|बृहस्पतिवार|वीरवार|थर्सडे",
  "friday|fri|sh?ukra?[vw]aa?r|शुक्रवार|फ्राइडे|फ्राईडे",
  "saturday|shani[vw]aa?r|शनिवार|सैटरडे",
];
const WD = DAYS.join("|");
const dayIndex = (s: string) => DAYS.findIndex((re) => new RegExp(`^(?:${re})$`).test(s));

// Hindi 1 to 99, by position. A speech engine writes them in either script and in many spellings; "/" parts the spellings.
const HI_LATIN =
  "ek do teen/tin char/chaar paanch/panch chhe/chhah/cheh saat aath nau das/dus gyarah/gyaarah barah/baarah terah chaudah pandrah solah satrah atharah/athaarah unnis/unnees bees/bis " +
  "ikkis/ikkees baais/bais/baees teis/teyis chaubis/chaubees pachees/pachis/pacchis/pachchis chhabbis/chabbis sattais/sattaais atthais/athais untis/untees tees/tis " +
  "ikattis/ikatis battis/battees taintis/taintees chauntis/chautis paintees/paintis chhattis/chattis saintis/saintees adtis/adtees untalis/untaalis chalis/chaalis/chalees " +
  "iktalis/iktaalis bayalis/bayaalis taintalis/taintaalis chavalis/chauvalis paintalis/paintaalis chhiyalis/chiyalis saintalis/saintaalis adtalis/adtaalis unchas/unchaas pachas/pachaas " +
  "ikyavan/ikyawan bavan/bawan tirepan/tirpan chauvan/chauwan pachpan chhappan/chappan sattavan/sattawan atthavan/athavan/atthawan unsath saath " +
  "iksath basath tiresath/tirsath chaunsath/chausath painsath chhiyasath/chiyasath sadsath adsath unhattar sattar " +
  "ikhattar bahattar tihattar chauhattar pachattar/pachhattar chhihattar/chihattar sathattar/satattar athhattar/athattar unasi/unyasi assi " +
  "ikyasi bayasi tirasi chaurasi pachasi chhiyasi/chiyasi sattasi atthasi/athasi navasi/nawasi nabbe " +
  "ikyanve/ikyanave banve/banave tiranve/tiranave chauranve/chauranave pachanve/pachanave chhiyanve/chiyanve sattanve/sattanave atthanve/athanve ninyanve/ninyanave";
const HI_DEVA =
  "एक दो तीन चार पांच/पाँच छह/छः/छे सात आठ नौ दस ग्यारह बारह तेरह चौदह पंद्रह/पन्द्रह सोलह सत्रह अठारह उन्नीस बीस " +
  "इक्कीस बाईस/बाइस तेईस/तेइस चौबीस पच्चीस छब्बीस सत्ताईस/सत्ताइस अट्ठाईस/अट्ठाइस/अठाईस उनतीस/उन्तीस तीस " +
  "इकतीस/इकत्तीस बत्तीस तैंतीस/तेंतीस चौंतीस पैंतीस छत्तीस सैंतीस अड़तीस उनतालीस/उन्तालीस चालीस " +
  "इकतालीस बयालीस तैंतालीस चौवालीस/चवालीस पैंतालीस छियालीस सैंतालीस अड़तालीस उनचास पचास " +
  "इक्यावन बावन तिरेपन/तिरपन चौवन पचपन छप्पन सत्तावन अट्ठावन/अठावन उनसठ साठ " +
  "इकसठ बासठ तिरेसठ/तिरसठ चौंसठ पैंसठ छियासठ सड़सठ अड़सठ उनहत्तर/उनत्तर सत्तर " +
  "इकहत्तर बहत्तर तिहत्तर चौहत्तर पचहत्तर छिहत्तर सतहत्तर अठहत्तर उनासी/उन्यासी अस्सी " +
  "इक्यासी बयासी तिरासी चौरासी पचासी छियासी सत्तासी अट्ठासी/अठासी नवासी नब्बे " +
  "इक्यानवे बानवे तिरानवे चौरानवे पचानवे/पंचानवे छियानवे सत्तानवे अट्ठानवे/अठानवे निन्यानवे";
const counted = (list: string) => Object.fromEntries(list.split(" ").flatMap((alts, i) => alts.split("/").map((w) => [clean(w), i + 1])));
const UNITS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17, eighteen: 18, nineteen: 19,
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
  ...counted(HI_LATIN),
  ...counted(HI_DEVA),
};
const NUMWORD = Object.keys(UNITS).join("|");
const NUMW = `\\d{1,3}|an?|${NUMWORD}`;
const small = (s: string) => (s === "a" || s === "an" ? 1 : (UNITS[s] ?? Number(s)));

const UNIT_D = "days?|din|दिन|weeks?|hafte|hafta|हफ्ते|हफ्ता|months?|mahine|mahina|महीने|महीना";
const TARIKH = "tarikh|tareekh|taarikh|tarik|तारीख";
const RANGE = "\\s*(?:-|–|to|se|ya|or|से|या)\\s*";
const CLOCKW = "am|pm|a m|p m|baje|बजे|o clock|oclock";
// What may follow "the 25th" or "30/12" when it is a day: nothing, or a word that leaves it one ("25th tak"). "1st week", "3/4 of" are not days.
const AFTER_DAY = new Set("§ tak ko se ke ki pe par by at or and ya aur tk max latest pakka morning evening afternoon night subah shaam sham raat eod cob itself hi only sharp is this तक को से के की पर या और ही सुबह शाम रात".split(" "));
// Words left beside a day that can change which day is meant: a number, a month, "week", "quarter", "or". With one of them nothing is claimed.
const UNSURE = new RegExp(
  W(`[\\p{L}\\p{M}]*\\d[\\p{L}\\p{M}\\p{N}/:-]*|${MON}|${NUMWORD}|weeks?|months?|quarter|half|phase|sprint|years?|fortnight|second|third|fourth|fifth|alternate|every|each|either|between|or|ya|hafte|hafta|saptah|mahine|mahina|saal|din|days?|hours?|ghante|aadha|har|हफ्ते|हफ्ता|सप्ताह|महीने|महीना|साल|दिन|घंटे|या|हर|आधा`).source,
  "u",
);

const NEXTWK = "next week|agle (?:hafte|week|saptah)|अगले (?:हफ्ते|सप्ताह|वीक)";

/** What a deadline phrase means: `best` when there is one answer, `accept` every day it could fairly mean, `past` when the words point backwards. */
export type Due = { best: string | null; accept: string[]; past?: boolean };

/**
 * A spoken deadline ("Friday", "kal tak", "25 December", "in 3 days", "महीने के अंत तक") as a day, counted from `today`
 * (YYYY-MM-DD, the meeting's day). null: no date phrase in the text. `best` null: there is one, but it has two readings
 * ("next Friday", "Friday" said on a Friday), so the caller keeps what it has.
 */
export function resolveDue(text: string, today: string): Due | null {
  let t = ` ${clean(text).replace(/[.,;()!?'"’‘]+/g, " ")} `;
  const found: (Due & { weak?: boolean })[] = [];
  const take = (re: RegExp, fn: (...g: string[]) => (Due & { weak?: boolean }) | null) => {
    t = t.replace(re, (...m) => {
      const r = fn(...(m.slice(1, -2) as string[]));
      if (!r) return m[0];
      found.push(r);
      return " § ";
    });
  };
  const one = (d: string): Due => ({ best: d, accept: [d], ...(d < today ? { past: true } : {}) });
  const amb = (...ds: string[]): Due => ({ best: null, accept: ds });
  const [y, mo, dd] = parts(today);
  const wd = weekdayOf(today);
  const monday = addDays(today, -((wd + 6) % 7));
  /** A day and month with no year: this year's when still ahead, next year's when long gone, else it may be a past date as spoken. */
  const yearless = (m: number, d: number): Due | null => {
    if (!valid(y, m, d)) return null; // "Feb 29" outside a leap year: not guessed
    const here = iso(y, m, d);
    if (here >= today) return one(here);
    if ((utc(today) - utc(here)) / 86_400_000 > 180) return valid(y + 1, m, d) ? one(iso(y + 1, m, d)) : null;
    return { best: null, accept: [here, ...(valid(y + 1, m, d) ? [iso(y + 1, m, d)] : [])], past: true };
  };
  const dated = (d: number, m: number, year?: string) => {
    if (!year) return yearless(m, d);
    const full = year.length === 2 ? 2000 + Number(year) : Number(year);
    return valid(full, m, d) ? one(iso(full, m, d)) : null;
  };

  const unsure = (r: Due | null): Due | null => r && { best: null, accept: r.accept, ...(r.past ? { past: true } : {}) };
  const span = (unit: string) => (/^(week|haft|हफ्त)/.test(unit) ? [7, 7] : /^(month|mahin|महीन)/.test(unit) ? [28, 31] : [1, 1]);
  const wordDay = (w: string) => (/^\d+$/.test(w) ? +w : (UNITS[w] ?? 0));

  take(W("(\\d{4})-(\\d{2})-(\\d{2})"), (a, b, c) => (valid(+a, +b, +c) ? one(iso(+a, +b, +c)) : null));
  // "in 3-4 days", "do teen din mein", "within 2-3 weeks": any day in the range, none of them the answer.
  take(W(`(?:(within|in) )?(${NUMW})(?:${RANGE}|\\s+)(${NUMW}) (${UNIT_D})`), (pre, a, b, unit) => {
    const [lo, hi] = [small(a) * span(unit)[0], small(b) * span(unit)[1]];
    if (!(small(a) < small(b)) || hi > 400) return null;
    return amb(...Array.from({ length: hi - (pre === "within" ? 0 : lo) + 1 }, (_, i) => addDays(today, (pre === "within" ? 0 : lo) + i)));
  });
  // A time of day is no date: "5-6 pm" is not 5 June, and "Friday 5pm" is Friday.
  t = t.replace(W(`(?:\\d{1,2}(?::\\d{2})?(?:${RANGE}\\d{1,2}(?::\\d{2})?)?\\s*|(?:${NUMWORD})(?:(?:${RANGE}|\\s+)(?:${NUMWORD}))? )(?:${CLOCKW})|\\d{1,2}:\\d{2}`), " ");
  // "30/12". "10/1" is 10 January here and 1 October in America; "3-4" may be a range, "3/4 of" a share: all keep the model's date.
  take(W("(\\d{1,2})([/-])(\\d{1,2})(?:[/-](\\d{2}|\\d{4}))?(?=\\s*(\\S*))"), (d, sep, m, yr, after) => {
    const r = dated(+d, +m, yr);
    const other = +d !== +m ? dated(+m, +d, yr) : null;
    if (!r) return unsure(other);
    if ((sep === "-" && !yr) || (after && !AFTER_DAY.has(after))) return unsure(r);
    return other ? { best: null, accept: [...r.accept, ...other.accept], ...(r.past || other.past ? { past: true } : {}) } : r;
  });
  take(W(`(\\d{1,2})(?:st|nd|rd|th)? (?:of )?(${MON})(?: (\\d{4}))?`), (d, m, yr) => dated(+d, monthOf(m), yr));
  take(W(`(${MON}) (\\d{1,2})(?:st|nd|rd|th)?(?: (\\d{4}))?`), (m, d, yr) => dated(+d, monthOf(m), yr));
  // "पच्चीस दिसंबर", "pachees December".
  take(W(`([\\p{L}\\p{M}]+) (${MON})(?: (\\d{4}))?`), (d, m, yr) => (wordDay(d) ? dated(wordDay(d), monthOf(m), yr) : null));
  // A month with no day ("end of January", "mid Jan", "March"): some day in it, none of them the answer.
  take(W(`(?<!\\d\\s*)(${MON})(?: (\\d{4}))?(?!\\s*\\d)`), (m, yr) => {
    const [yy, mm] = [yr ? +yr : monthOf(m) < mo ? y + 1 : y, monthOf(m)];
    return amb(...Array.from({ length: new Date(Date.UTC(yy, mm, 0)).getUTCDate() }, (_, i) => iso(yy, mm, i + 1)));
  });
  // Backwards: never a deadline, but a past date the notes may carry as spoken.
  take(W("yesterday"), () => one(addDays(today, -1)));
  take(W(`(?:last|pichh?le|पिछले) (?:week|month|hafte|mahine|हफ्ते|महीने|${WD})`), () => ({ best: null, accept: [], past: true }));
  // "three days from today": counted before "today" is read on its own.
  take(W(`(?:in )?(${NUMW}) (days?|weeks?|din|hafte|दिन|हफ्ते) (?:from (?:now|today)|hence|later|(?:ke )?baad|(?:के )?बाद)`), (n, unit) => {
    const days = small(n) * (/^(week|hafte|हफ्ते)/.test(unit) ? 7 : 1);
    return days > 0 && days <= 366 ? one(addDays(today, days)) : null;
  });
  take(W("day after tomorrow|parso|parson|parsu|परसों|परसो"), () => one(addDays(today, 2)));
  // "Monday next week" is the Monday of the week after this one. On a Sunday "next week" may start tomorrow or in eight days.
  const inNextWeek = (name: string) => {
    const day = addDays(monday, 7 + ((dayIndex(name) + 6) % 7));
    return wd === 0 ? amb(day, addDays(day, -7)) : one(day);
  };
  take(W(`(?:${NEXTWK})(?: (?:on|ko|ke|को|के))? (${WD})`), inNextWeek);
  take(W(`(${WD})(?: of)? (?:${NEXTWK})`), inNextWeek);
  // "next Friday": the coming one or the one after. Only on a Friday is it plain.
  take(W(`(?:next|agle|agli|अगले|अगली) (${WD})`), (name) => {
    const ahead = (dayIndex(name) - wd + 7) % 7;
    return ahead === 0 ? one(addDays(today, 7)) : amb(addDays(today, ahead), addDays(today, ahead + 7));
  });
  take(W(`(?:(?:this|coming|is|इस) )?(${WD})`), (name) => {
    const ahead = (dayIndex(name) - wd + 7) % 7;
    return ahead === 0 ? amb(today, addDays(today, 7)) : one(addDays(today, ahead));
  });
  take(W("today|tonight|aaj|आज|टुडे"), () => one(today));
  // "EOD Friday" means Friday: the time of day counts only when no day is named.
  take(W("eod|cob|end of (?:the )?day"), () => ({ ...one(today), weak: true }));
  take(W("tomorrow|tmrw|kal|कल|टुमॉरो|टुमारो"), () => one(addDays(today, 1)));
  take(W(`within (${NUMW}) (days?|weeks?)`), (n, unit) => {
    const days = small(n) * (unit.startsWith("week") ? 7 : 1);
    return days > 0 && days <= 366 ? { best: addDays(today, days), accept: Array.from({ length: days + 1 }, (_, i) => addDays(today, i)) } : null;
  });
  take(W(`in (${NUMW}) (days?|weeks?)`), (n, unit) => {
    const days = small(n) * (unit.startsWith("week") ? 7 : 1);
    return days > 0 && days <= 366 ? one(addDays(today, days)) : null;
  });
  take(W(`(${NUMW}) (din|दिन|days?|hafte|हफ्ते|weeks?) (?:mein|me|में|ke andar|के अंदर|ke bhitar|के भीतर)`), (n, unit) => {
    const days = small(n) * (/^(hafte|हफ्ते|week)/.test(unit) ? 7 : 1);
    return days > 0 && days <= 366 ? one(addDays(today, days)) : null;
  });
  // "the 25th", "25 tarikh", "पच्चीस तारीख": this month when still ahead, else next month.
  const [ny, nm] = mo === 12 ? [y + 1, 1] : [y, mo + 1];
  const dayOf = (d: number) => (d >= dd && valid(y, mo, d) ? one(iso(y, mo, d)) : d && d < dd && valid(ny, nm, d) ? one(iso(ny, nm, d)) : null);
  // "agle mahine ki 5 tarikh", "the 5th of next month".
  const NEXTMO = "next month|agle mahine|अगले महीने";
  take(W(`(?:${NEXTMO})(?: (?:ki|ke|की|के|on|the))* (\\d{1,2})(?:st|nd|rd|th)?(?: (?:${TARIKH}))?`), (d) => (valid(ny, nm, +d) ? one(iso(ny, nm, +d)) : null));
  take(W(`(?:the )?(\\d{1,2})(?:st|nd|rd|th)? of (?:${NEXTMO})`), (d) => (valid(ny, nm, +d) ? one(iso(ny, nm, +d)) : null));
  take(W(`([\\p{L}\\p{M}]+|\\d{1,2}) (?:${TARIKH})`), (d) => dayOf(wordDay(d)));
  // An ordinal before a noun is not a day of the month: "1st week of February", "2nd draft".
  take(W("(?:the )?(\\d{1,2})(?:st|nd|rd|th)(?=\\s*(\\S*))"), (d, after) => (after && !AFTER_DAY.has(after) ? unsure(dayOf(+d)) : dayOf(+d)));
  take(W("(?:end of|by) next month|(?:next month|agle mahine|अगले महीने)(?: (?:ke|के) (?:end|ant|aakhir|akhir|अंत|आखिर))?"), () => amb());
  take(W("end of (?:the |this )?month|monthend|month end|eom|(?:is )?(?:mahine|month) ke (?:end|ant|aakhir|akhir)|(?:इस )?महीने के (?:अंत|आखिर|एंड)"), () => {
    const last = iso(y, mo, new Date(Date.UTC(y, mo, 0)).getUTCDate());
    const back = [0, 0, 0, 0, 0, 0, 1][weekdayOf(last)] + (weekdayOf(last) === 0 ? 2 : 0); // the last working day, for a month ending on a weekend
    return { best: last, accept: [...new Set([last, addDays(last, -back)])].filter((d) => d >= today) };
  });
  // The week's end is Friday for an office and Sunday on the calendar: Friday unless the answer already has one of the three.
  take(W("end of (?:the |this )?week|eow|(?:is )?(?:hafte|week) ke (?:end|ant|aakhir|akhir)|(?:इस )?हफ्ते के (?:अंत|आखिर|एंड)"), () => {
    const ends = [4, 5, 6].map((n) => addDays(monday, n)).filter((d) => d >= today);
    return { best: ends.length === 3 ? ends[0] : null, accept: ends };
  });
  take(W("weekend|week end"), () => amb(...[5, 6].map((n) => addDays(monday, n)).filter((d) => d >= today)));
  take(W(NEXTWK), () => amb(...Array.from({ length: 7 }, (_, i) => addDays(monday, 7 + i))));
  take(W("this week|is hafte|इस हफ्ते"), () => amb(...Array.from({ length: 7 }, (_, i) => addDays(monday, i)).filter((d) => d >= today)));

  if (!found.length) return null;
  const strong = found.some((f) => !f.weak) ? found.filter((f) => !f.weak) : found;
  const bests = [...new Set(strong.flatMap((f) => (f.best ? [f.best] : [])))];
  const accept = [...new Set(strong.flatMap((f) => f.accept))];
  const past = strong.some((f) => f.past);
  // "a week from Friday", "before Thursday", "Friday ke baad": the day named is not the day meant, so nothing is claimed.
  // The same when a word is left that can change the day ("5 ya 6 tarikh", "Friday of the 2nd week", "every Friday").
  if (W("from|after|before|later|earlier|baad|pehle|pahle|बाद|पहले").test(t) || UNSURE.test(t)) return { best: null, accept, ...(past ? { past } : {}) };
  // One answer when every phrase agrees with it ("Friday, Dec 25", "Friday this week").
  const agreed = bests.length === 1 && strong.every((f) => f.best === bests[0] || (!f.best && f.accept.includes(bests[0])));
  return { best: agreed ? bests[0] : null, accept: agreed ? [...new Set(strong.filter((f) => f.best).flatMap((f) => f.accept))] : accept, ...(past ? { past } : {}) };
}

/** Words that speak of time without being a date we can work out; with resolveDue, what counts as "a date was said here". */
const TIMEISH = W(`week|weeks|month|months|hafte|hafta|mahine|mahina|tarikh|tareekh|morning|evening|afternoon|night|subah|shaam|sham|raat|dopahar|asap|soon|jaldi|turant|quarter|o'?clock|baje|\\d{1,2}\\s*(?:am|pm)|\\d{1,2}(?:st|nd|rd|th)|${MON}|q[1-4]|fortnight|(?:${NUMW})(?:${RANGE}(?:${NUMW}))? (?:days?|din|दिन|hours?|hrs?|ghante|घंटे|years?|saal|साल)|days|dino|dinon|दिनों|hours|ghante|घंटे|हफ्ते|हफ्ता|महीने|महीना|तारीख|सुबह|शाम|रात|दोपहर|बजे|जल्दी|तुरंत`);
const dateish = (text: string, today: string) => resolveDue(text, today) !== null || new RegExp(TIMEISH.source, "u").test(clean(text));

// Words of a deadline that say nothing by themselves: "by", "tak", "next".
const DUE_STOP = new Set("by till until before on the end of next this coming at in a an or and around about tak ko se pehle ke is agle agli tk तक को से पहले के इस अगले अगली".split(" "));
const bare = (w: string) => w.replace(/^(\d+)(st|nd|rd|th)$/, "$1");

/* Names --------------------------------------------------------------------------------------------------- */

const EVERYONE = /^(everyone|everybody|all|all of us|team|the team|sab|sabhi|sab log|सब|सभी|सब लोग)$/i;
const MACHINE = /^((client )?speaker \d+|unknown speaker|unknown|room|them|us)$/i;
const TITLES = new Set(["mr", "mrs", "ms", "dr", "sir", "madam", "maam", "ji", "bhai", "bhaiya", "didi", "the", "and"]);

// Devanagari consonants in Latin letters; vowels are dropped on both sides, so only these matter.
const DEVA: Record<string, string> = { क: "k", ख: "k", ग: "g", घ: "g", ङ: "n", च: "c", छ: "c", ज: "j", झ: "j", ञ: "n", ट: "t", ठ: "t", ड: "d", ढ: "d", ण: "n", त: "t", थ: "t", द: "d", ध: "d", न: "n", प: "p", फ: "f", ब: "b", भ: "b", म: "m", य: "y", र: "r", ल: "l", व: "v", श: "s", ष: "s", स: "s", ह: "h", "ं": "n", "ँ": "n", "ृ": "r" };
const isDeva = (w: string) => /[\u0900-\u097f]/.test(w);
/**
 * A name's consonants, the same for "Siddharth" and "सिद्धार्थ", "Krishna" and "कृष्ण", "Sunny" and "सनी". A "y" after the first
 * letter counts as a vowel, since the two scripts disagree on it.
 */
export function skeleton(word: string): string {
  const w = clean(word);
  const latin = isDeva(w)
    ? [...w].map((c) => DEVA[c] ?? "").join("")
    : w.replace(/ph/g, "f").replace(/sh/g, "s").replace(/c(?!h)/g, "k").replace(/chh?/g, "c").replace(/([kgtdbj])h/g, "$1").replace(/w/g, "v").replace(/z/g, "j").replace(/q/g, "k").replace(/x/g, "ks").replace(/[aeiou]/g, "").replace(/[^a-z]/g, "");
  return (latin.slice(0, 1) + latin.slice(1).replace(/y/g, "")).replace(/(.)\1+/g, "$1");
}

const nasal = (sk: string) => `~${sk.replace(/m/g, "n")}`;

function editDistance(a: string, b: string, max: number): number {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) row[j] = Math.min(prev[j] + 1, row[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    prev = row;
  }
  return prev[b.length];
}

/** Is this name's word one of the known words: the same, a close spelling (Meera/Mira, Kashif/Kasif), or the same name in the other script. */
function knownName(word: string, known: Set<string>, skeletons: Set<string>): boolean {
  if (known.has(word)) return true;
  const sk = skeleton(word);
  // Across scripts only the consonants can be compared; within Latin a short name must match as written.
  const other = isDeva(word) ? "l:" : "d:";
  // "m" and "n" before a consonant are one sign in Devanagari (संपत, Sampat): alike in names of three consonants or more.
  if (sk.length >= 2 && (skeletons.has(other + sk) || (sk.length >= 3 && skeletons.has(other + nasal(sk))))) return true;
  // A long name one consonant off in the other script (Krishnan, कृष्ण) is as likely the same person: kept.
  if (sk.length >= 4) for (const k of skeletons) if (k.startsWith(other) && k[2] !== "~" && editDistance(sk, k.slice(2), 1) <= 1) return true;
  if (isDeva(word) || word.length < 5) return false;
  const max = word.length >= 8 ? 2 : 1;
  for (const k of known) if (k[0] === word[0] && !isDeva(k) && editDistance(word, k, max) <= max) return true;
  return false;
}

/* Figures ------------------------------------------------------------------------------------------------- */

const HUNDRED = new Set(["hundred", "hundreds", "sau", "सौ"]);
const MULT: Record<string, number> = { k: 1e3, thousand: 1e3, thousands: 1e3, hazaar: 1e3, hazar: 1e3, hajar: 1e3, hajaar: 1e3, हजार: 1e3, lakh: 1e5, lakhs: 1e5, lac: 1e5, lacs: 1e5, lakhon: 1e5, लाख: 1e5, crore: 1e7, crores: 1e7, cr: 1e7, karod: 1e7, करोड: 1e7, million: 1e6, mn: 1e6, billion: 1e9, bn: 1e9 };
const FIXED: Record<string, number> = { dedh: 1.5, डेढ: 1.5, dhai: 2.5, adhai: 2.5, ढाई: 2.5, अढाई: 2.5 };
const SHIFT: Record<string, number> = { saadhe: 0.5, sadhe: 0.5, साढे: 0.5, sava: 0.25, sawa: 0.25, सवा: 0.25, paune: -0.25, पौने: -0.25 };
const MONEY = new Set(["₹", "$", "rs", "inr", "rupees", "rupee", "rupaye", "rupay", "rupaiye", "रुपये", "रुपए", "रुपया", "रुपयों"]);
const PERCENT = new Set(["%", "percent", "pratishat", "प्रतिशत", "परसेंट", "पर्सेंट"]);
const ABOUT = new Set(["~", "about", "around", "approx", "approximately", "roughly", "nearly", "almost", "lagbhag", "kareeb", "karib", "लगभग", "करीब"]);
const CLOCK = new Set(["am", "pm", "baje", "बजे", "o'clock", "oclock"]);
const ORDINAL = new Set(["st", "nd", "rd", "th"]);
// Words before "percent" or "lakh" that are no figure the reader missed.
const READ = new Set("a an the per of in to by is few several many some half point and or aur ya kai kuch kitne kitna what how which that this कई कुछ कितने कितना प्रति और या".split(" "));

type Tok = { s: string; n?: number; digits?: number };
const figureToks = (text: string): Tok[] =>
  (clean(text).match(/\d[\d,]*(?:\.\d+)?|[\p{L}\p{M}]+(?:'[\p{L}]+)?|[₹$%~:]/gu) ?? []).map((s) => {
    if (!/^\d/.test(s)) return { s };
    const plain = s.replace(/,/g, "").replace(/\.$/, "");
    return { s, n: Number(plain), digits: plain.split(".")[0].length };
  });

/** One spoken or written number: "1,50,000", "1.5 lakh", "dedh lakh", "two hundred fifty", "3.2k". `from`/`to`: its tokens. */
type Run = { value: number; alt?: number; from: number; to: number; mult: boolean; digits: number; hasDigits: boolean };

/** The numbers of a text. `parts`: every piece too ("5 lakh 20" also gives 500000 and 20), for the side that is searched. */
function numberRuns(t: Tok[]): { runs: Run[]; parts: number[] } {
  const runs: Run[] = [];
  const pieces: number[] = [];
  let total = 0, cur: number | null = null, from = -1, mult = false, digits = 0, hasDigits = false, shift = 0, last = -1, worded = false, skip = 0;
  const flush = () => {
    // `alt`: without a tail that may be the next thing counted ("5 lakh, 20 people").
    if (from >= 0 && (total || cur !== null)) runs.push({ value: total + (cur ?? 0), ...(total && cur !== null ? { alt: total } : {}), from, to: last, mult, digits, hasDigits });
    total = 0; cur = null; from = -1; mult = false; digits = 0; hasDigits = false; shift = 0; worded = false;
  };
  const start = (i: number) => { if (from < 0) from = i; last = i; };
  t.forEach((k, i) => {
    if (skip) { skip--; last = i; return; }
    const unit = k.n ?? UNITS[k.s] ?? FIXED[k.s];
    // "one and a half lakh", "two and half", "one point five crore".
    if (cur !== null && k.s === "and" && (t[i + 1]?.s === "half" || (t[i + 1]?.s === "a" && t[i + 2]?.s === "half"))) {
      cur += 0.5;
      skip = t[i + 1].s === "a" ? 2 : 1;
      pieces.push(cur);
    } else if (cur !== null && Number.isInteger(cur) && k.s === "point" && t[i + 1] && (t[i + 1].n ?? UNITS[t[i + 1].s] ?? 10) < 10) {
      for (let j = i + 1, f = 0.1; t[j] && Number.isInteger(t[j].n ?? UNITS[t[j].s] ?? 0.5) && (t[j].n ?? UNITS[t[j].s]) < 10; j++, f /= 10) {
        cur += (t[j].n ?? UNITS[t[j].s]) * f;
        skip++;
      }
      pieces.push(cur);
    } else if (unit !== undefined) {
      // A word joins only a number in words ("two hundred fifty"), never digits: "500 do not" is 500.
      const joins = worded && k.n === undefined && FIXED[k.s] === undefined && cur !== null && Number.isInteger(cur) && ((cur % 100 === 0 && cur > 0 && unit < 100) || (cur % 10 === 0 && cur % 100 !== 0 && unit < 10 && unit > 0));
      if (joins) cur = cur! + unit;
      else {
        if (cur !== null) flush();
        const keep = shift;
        start(i);
        cur = unit + keep;
        shift = 0;
        worded = k.n === undefined;
      }
      start(i);
      if (k.n !== undefined) { hasDigits = true; digits = Math.max(digits, k.digits ?? 0); }
      pieces.push(unit, cur!);
    } else if (SHIFT[k.s] !== undefined) {
      flush();
      shift = SHIFT[k.s];
      from = i; last = i;
    } else if (HUNDRED.has(k.s) && (cur !== null || k.s !== "so")) {
      start(i);
      cur = (cur ?? 1) * 100;
      worded = true;
      pieces.push(cur);
    } else if (MULT[k.s] !== undefined && (k.s.length > 2 || cur !== null)) {
      start(i);
      const chunk = (cur ?? 1) * MULT[k.s];
      total += chunk; cur = null; mult = true;
      pieces.push(chunk, total);
    } else if (k.s === "and" && HUNDRED.has(t[i - 1]?.s)) {
      // "two hundred and fifty": the run goes on.
    } else flush();
  });
  flush();
  return { runs, parts: [...pieces, ...runs.map((r) => r.value)] };
}

const key = (n: number) => String(Math.round(n * 1000) / 1000);

/** The figures of a note line worth checking: money, percentages, lakh and crore, clock times, and any number of three digits or more that is no year. */
function claims(text: string): { value: number; alt?: number; minutes?: number; pct?: boolean }[] {
  const t = figureToks(text);
  const out: { value: number; alt?: number; minutes?: number; pct?: boolean }[] = [];
  const { runs } = numberRuns(t);
  const used = new Set<number>();
  for (const r of runs) {
    if (used.has(r.from)) continue;
    const before = t[r.from - 1]?.s, before2 = t[r.from - 2]?.s, next = t[r.to + 1]?.s, next2 = t[r.to + 2];
    // "~80%", "about ₹1,000": an estimate, often worked out and not spoken.
    if (ABOUT.has(before ?? "") || (MONEY.has(before ?? "") && ABOUT.has(before2 ?? ""))) continue;
    // "Dec 16", "16th", "16 December": a date, checked with the deadlines.
    if (ORDINAL.has(next ?? "") || monthOf(next ?? "") || monthOf(before ?? "")) continue;
    if (next === ":" && next2?.n !== undefined && r.hasDigits && r.value < 24 && next2.n < 60) {
      out.push({ value: r.value, minutes: next2.n });
      used.add(r.to + 2);
      continue;
    }
    if (CLOCK.has(next ?? "") && r.value <= 24) { out.push({ value: r.value, minutes: 0 }); continue; }
    const marked = r.mult || MONEY.has(before ?? "") || MONEY.has(next ?? "") || PERCENT.has(next ?? "");
    const year = r.hasDigits && r.digits === 4 && Number.isInteger(r.value) && r.value >= 1900 && r.value <= 2100 && !/,/.test(t[r.from].s) && !marked;
    if (marked || (r.hasDigits && r.digits >= 3 && !year)) out.push({ value: r.value, alt: r.alt, pct: PERCENT.has(next ?? "") });
  }
  return out;
}

const HALF = W("half|saadhe|sadhe|साढे|thirty");
const QUARTER = W("quarter|sava|sawa|paune|सवा|पौने");

/* The check ----------------------------------------------------------------------------------------------- */

const CHECK = " (check the figure)";

/**
 * The parsed notes with every owner, deadline and figure the transcript and typed notes don't carry taken out or marked.
 * `changes` lists what was done, for tests and the scoring harness; the caller logs only how many of each kind.
 */
export function verifyNotes(parsed: Notes, ctx: VerifyContext): { notes: Notes; changes: Change[] } {
  const changes: Change[] = [];
  const today = meetingDay(ctx.heldAt, ctx.timeZone);
  const lines = new Map(ctx.segments.map((s) => [s.id, s.text]));
  const typed = ctx.noteTexts.map((n) => n.text).filter((x) => x?.trim());
  const all = [...lines.values(), ...typed];
  if (!all.some((x) => x.trim())) return { notes: parsed, changes }; // nothing to compare with
  const words = new Set(all.flatMap(toks).map(bare));

  // Are these words in one script and what was said mostly in the other? Then "not found" proves little.
  const letters = all.join(" ").match(/\p{L}/gu) ?? [];
  const devaShare = letters.length ? letters.filter(isDeva).length / letters.length : 0.5;
  const otherScript = (ws: string[]) => ws.length > 0 && (ws.every((w) => !isDeva(w)) ? devaShare > 0.5 : ws.every(isDeva) && devaShare < 0.5);

  /* Owners: attendees, the transcript's named speakers, and every word of the transcript and notes. */
  const names = new Set([...words, ...[...ctx.attendees, ...ctx.segments.map((s) => s.speaker).filter((s) => !MACHINE.test(s.trim()))].flatMap(toks)]);
  const skeletons = new Set([...names].flatMap((w) => [skeleton(w), nasal(skeleton(w))].map((sk) => `${isDeva(w) ? "d" : "l"}:${sk}`)));
  const ownerOk = (name: string) => {
    if (EVERYONE.test(name.trim())) return true;
    const own = toks(name.replace(/\(.*?\)/g, " ")).filter((w) => w.length >= 3 && !TITLES.has(w));
    if (!own.length || own.some((w) => knownName(w, names, skeletons))) return true; // nothing to judge by: kept
    // A name with one consonant ("Isha") cannot be compared across scripts: kept when the words are in the other script.
    return otherScript(own) && own.every((w) => skeleton(w).length < 2);
  };

  /* Deadlines. */
  const fixDue = (a: Notes["actionItems"][number]) => {
    let { dueText, dueDate } = a;
    const cited = a.segmentIds.flatMap((id) => (lines.has(id) ? [lines.get(id)!] : []));
    const scope = [...(cited.length ? cited : lines.values()), ...typed];
    const r = dueText ? resolveDue(dueText, today) : null;
    if (dueText && r && r.accept.length) {
      const own = toks(dueText).map(bare).filter((w) => !DUE_STOP.has(w));
      // The day's own word ("Friday") is what must have been said; "5pm" beside it may be written another way.
      const named = own.some((w) => /\p{L}/u.test(w)) ? own.filter((w) => /^[\p{L}\p{M}]+$/u.test(w)) : own;
      const said = !named.length || named.some((w) => words.has(w)) || scope.some((l) => resolveDue(l, today)?.accept.some((d) => r.accept.includes(d)));
      // Not found, but the words are in the other script than the talk, or only a number while the lines do speak of time: kept.
      const doubt = otherScript(named.filter((w) => /\p{L}/u.test(w))) || (!named.some((w) => /\p{L}/u.test(w)) && scope.some((l) => dateish(l, today)));
      if (!said && !doubt) {
        changes.push({ kind: "due_dropped", before: `${dueText} / ${dueDate ?? "-"}`, after: "-" });
        return { ...a, dueText: null, dueDate: null };
      }
      // Only a date the model gave is corrected; none stays none (it may have found the words unclear).
      if (r.best && dueDate && dueDate !== r.best && !r.accept.includes(dueDate)) {
        // "by Friday" in talk of next week: the Friday a week on is a fair reading, so it stays.
        const weekOn = dueDate === addDays(r.best, 7) && scope.some((l) => new RegExp(W("next|agle|agli|अगले|अगली").source, "u").test(clean(l)));
        if (!weekOn) {
          changes.push({ kind: "due_date", before: dueDate, after: r.best });
          dueDate = r.best;
        }
      }
    } else if (dueDate && !r && !(dueText && dateish(dueText, today)) && !scope.some((l) => dateish(l, today))) {
      // A date with no spoken deadline behind it, and no word of time in the lines it cites.
      changes.push({ kind: "due_date_dropped", before: dueDate, after: "-" });
      dueDate = null;
    }
    // Never a deadline before the meeting's day, unless the words point back ("was due on Dec 20", "yesterday").
    if (dueDate && dueDate < today) {
      const back = (x: Due | null | undefined) => Boolean(x?.past && (!x.accept.length || x.accept.includes(dueDate!)));
      if (!(dueText ? back(r) : scope.some((l) => back(resolveDue(l, today))))) {
        changes.push({ kind: "due_date_dropped", before: dueDate, after: "-" });
        dueDate = null;
      }
    }
    return dueText === a.dueText && dueDate === a.dueDate ? a : { ...a, dueText, dueDate };
  };

  /* Figures. */
  const heard = numberRuns(all.flatMap((x) => [...figureToks(x), { s: "|" }]));
  const has = (n: number) => figures.has(key(n));
  const figures = new Set(heard.parts.map(key));
  const everything = all.map(clean).join("\n");
  // What the number reader could not read is not proof that a figure was not said:
  //  - "98765 43210" is one phone number, so neighbouring groups of digits also count joined;
  //  - a word it does not know straight before "percent" or "lakh" ("saadhe baais percent" in a new spelling) may be the
  //    figure, so percentages, or numbers of that size and more, are then not marked.
  let pctUnread = false, multUnread = Infinity;
  for (const x of all) {
    const tk = figureToks(x);
    tk.forEach((k, i) => {
      const whole = (j: number) => tk[j] && /^\d+$/.test(tk[j].s);
      for (let j = i, joined = ""; whole(j) && j < i + 4; j++) figures.add(key(Number((joined += tk[j].s))));
      const p = tk[i - 1]?.s;
      if (!p || !/^[\p{L}\p{M}]/u.test(p) || READ.has(p) || [UNITS, FIXED, SHIFT, MULT].some((m) => m[p] !== undefined) || HUNDRED.has(p)) return;
      if (PERCENT.has(k.s)) pctUnread = true;
      else if (HUNDRED.has(k.s) || (MULT[k.s] !== undefined && k.s.length > 2)) multUnread = Math.min(multUnread, MULT[k.s] ?? 100);
    });
  }
  const excused = (c: { value: number; minutes?: number; pct?: boolean }) => c.minutes === undefined && (c.pct ? pctUnread : c.value >= multUnread);
  const timeOk = (h: number, m: number) => {
    const hours = [h, h > 12 ? h - 12 : h + 12];
    if (!m) return hours.some(has);
    return hours.some((x) => has(x * 100 + m) || has(Number(`${x}.${pad(m)}`)) || has(x + m / 60) || (has(x) && (has(m) || (m === 30 && new RegExp(HALF.source, "u").test(everything)) || ((m === 15 || m === 45) && new RegExp(QUARTER.source, "u").test(everything)))));
  };
  const unheard = (...texts: (string | null | undefined)[]) => texts.some((x) => x && claims(x).some((c) => !excused(c) && (c.minutes === undefined ? !has(c.value) && !(c.alt && has(c.alt)) : !timeOk(c.value, c.minutes))));
  const flag = (text: string, ...more: (string | null | undefined)[]) => {
    if (text.includes(CHECK.trim()) || !unheard(text, ...more)) return text;
    // Before "(unverified)", so that mark stays last where its own check looks for it.
    const out = /\s\(unverified\)$/.test(text) ? text.replace(/\s\(unverified\)$/, `${CHECK} (unverified)`) : `${text}${CHECK}`;
    changes.push({ kind: "figure", before: text, after: out });
    return out;
  };

  const actionItems = parsed.actionItems.map((a) => {
    const due = fixDue(a);
    const owners = (due.ownerName ?? "").split(",").map((x) => x.trim()).filter(Boolean);
    const kept = owners.filter(ownerOk);
    if (kept.length !== owners.length) changes.push({ kind: "owner_dropped", before: due.ownerName ?? "-", after: kept.join(", ") || "-" });
    const text = flag(due.text, due.detail);
    return kept.length === owners.length && text === due.text ? due : { ...due, ownerName: kept.join(", ") || null, text };
  });
  const topics = parsed.topics.map((t) => ({ ...t, title: flag(t.title), points: t.points.map((p) => ({ ...p, text: flag(p.text) })) }));
  // keyPoints are the headline bullets under other ids (parseNotes): the same text goes in both.
  const bullets = topics.flatMap((t) => t.points);
  const keyPoints = parsed.keyPoints.map((k, i) => (bullets[i] && parsed.topics.flatMap((t) => t.points)[i]?.text === k.text ? { ...k, text: bullets[i].text } : k));
  const decisions = parsed.decisions.map((d) => ({ ...d, text: flag(d.text) }));
  const sections = parsed.sections.map((s) => ({ ...s, items: s.items.map((p) => ({ ...p, text: flag(p.text, ...((p as { sub?: string[] }).sub ?? [])) })) }));
  return { notes: { ...parsed, actionItems, topics, keyPoints, decisions, sections }, changes };
}

/** How many changes of each kind, for the log: never the content. */
export const changeCounts = (changes: Change[]) => changes.reduce<Record<string, number>>((n, c) => ({ ...n, [c.kind]: (n[c.kind] ?? 0) + 1 }), {});
