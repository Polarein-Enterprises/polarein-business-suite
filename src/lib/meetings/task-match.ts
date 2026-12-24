/*
 * 7.3: is this action item a task that already exists? Pure. Compares the item's words with open rows of a task table.
 * A wrong match is worse than none (the person would update someone else's task), so the rule is strict: the words that
 * carry meaning must be the same on both sides, or one side may add a single word to at least three shared ones. A
 * swapped word ("to Asha" / "to Ravi", "on iOS" / "on Android") or a different number is a different task. So is a
 * word that turns the meaning round on one side only ("Do not renew", "Cancel the renewal"), the same words in another
 * order ("Asha sends it to Ravi" / "Ravi sends it to Asha"), and the same words for a different assignee.
 */

export type MatchItem = { text: string; ownerUserId?: string | null; projectHint?: string | null };
export type MatchRow = { id: string; title: string; assigneeIds?: string[]; due?: string | null; done?: boolean };

/** Words that say nothing about which task it is (English, and the common Hindi and Hinglish ones). */
const STOP = new Set(
  ("a an the and or but of to for in on at by with from into about over as is are was were be been it its this that these those " +
    "we our us i my me you your he she they them their his her will shall should must need needs can could would please also then so " +
    "up out off all some any new again still just now today tomorrow asap soon next " +
    "ka ki ke ko se me mein par aur hai hain tha thi the ye yeh wo woh kar karo karna karni hona " +
    "का की के को से में पर और है हैं था थी यह वह कर करो करना करनी होना भी तो एक")
    .split(" "),
);

/** Verbs that only say "work on it" ("Finish the pricing deck" is the task "Pricing deck"). Stemmed forms. */
const WEAK = new Set("do mak finish complet finalis finaliz prepar creat work start begin continu wrap get handl ensur".split(" "));

const LATIN = /^[a-z]+$/;

/** Light stemming for English verbs and plurals; every other script is left as it is. */
export function stem(w: string): string {
  if (!LATIN.test(w) || w.length < 4) return w;
  let s = w;
  if (/ies$|ied$/.test(s)) s = s.slice(0, -3) + "i";
  else if (/ing$/.test(s) && s.length > 5) s = s.slice(0, -3);
  else if (/ed$/.test(s) && s.length > 4) s = s.slice(0, -2);
  else if (/(ss|us|is)$/.test(s)) s = s;
  else if (/(x|ch|sh|z|ss)es$/.test(s)) s = s.slice(0, -2);
  else if (/s$/.test(s)) s = s.slice(0, -1);
  if (s.length > 3 && /([b-df-hj-np-tv-z])\1$/.test(s) && !/(ll|ss|ff|zz)$/.test(s)) s = s.slice(0, -1); // planned -> plan
  if (s.length > 3 && s.endsWith("e")) s = s.slice(0, -1); // invoice, invoices, invoiced -> invoic
  if (s.length > 3 && s.endsWith("y")) s = s.slice(0, -1) + "i"; // company, companies -> compani
  return s;
}

/** Lower-case words; marks stay with their letters (Devanagari matras). */
const rawWords = (t: string) => t.normalize("NFKC").toLowerCase().split(/[^\p{L}\p{M}\p{N}]+/u).filter(Boolean);

/** The title as compared for "exactly the same": lower case, one space, no punctuation. */
export const normalTitle = (t: string) => rawWords(t).join(" ");

/** The words that say which task it is: no stop words, stemmed, once each. */
export function contentWords(t: string): string[] {
  return [...new Set(rawWords(t).filter((w) => !STOP.has(w)).map(stem))];
}

/** Words that turn a task into its opposite. On one side only, it is a different task. Compared stemmed, before stop words go. */
const REVERSE = new Set("not no never non don dont doesn doesnt won wont cannot cant shouldn shouldnt without cancel stop drop remove delete skip avoid undo revert reject decline hold pause nahi nahin mat na bina नहीं मत ना बिना रद्द बंद".split(" ").map(stem));
const reversing = (t: string) => [...new Set(rawWords(t).map(stem).filter((w) => REVERSE.has(w)))].sort().join(" ");

const strong = (t: string) => contentWords(t).filter((w) => !WEAK.has(w));
const hasDigit = (w: string) => /\p{N}/u.test(w);

/**
 * How sure we are that the row is the item's task, 0 to 1. 1: the same title. 0.9: the same meaningful words.
 * 0.8: one side adds one word to three or more shared ones. In both the shared words stand in the same order, and no
 * reversing word is on one side only. The same assignee adds 0.1; a row assigned only to someone else is 0. Anything else is 0.
 */
export function matchScore(item: MatchItem, row: MatchRow): number {
  if (row.done) return 0;
  const who = row.assigneeIds ?? [];
  if (item.ownerUserId && who.length && !who.includes(item.ownerUserId)) return 0; // someone else's task, whatever its title
  const a0 = strong(item.text);
  const b = new Set(strong(row.title));
  // The project's name is often said with the item and left out of the task's title (or the other way round).
  const project = new Set(item.projectHint ? contentWords(item.projectHint) : []);
  const a = new Set(a0.filter((w) => b.has(w) || !project.has(w)));
  let base = 0;
  if (normalTitle(item.text) && normalTitle(item.text) === normalTitle(row.title)) base = 1;
  else {
    const shared = [...a].filter((w) => b.has(w));
    const extraA = [...a].filter((w) => !b.has(w));
    const extraB = [...b].filter((w) => !a.has(w) && !project.has(w));
    if ([...extraA, ...extraB].some(hasDigit)) return 0; // "Q3" and "Q4", "invoice 114" and "invoice 115"
    if (reversing(item.text) !== reversing(row.title)) return 0; // "Renew the contract" and "Do not renew the contract"
    if (shared.join(" ") !== [...b].filter((w) => a.has(w)).join(" ")) return 0; // who does it for whom is in the order
    if (!extraA.length && !extraB.length && shared.length >= 2) base = 0.9;
    else if (shared.length >= 3 && extraA.length + extraB.length === 1) base = 0.8;
  }
  if (!base) return 0;
  if (item.ownerUserId && who.length) base += 0.1;
  return Math.max(0, Math.min(1, base));
}

export const MATCH_MIN = 0.8;

/** The one row to offer, or null. Ties go to the row with the same assignee, then the first given (the caller's order). */
export function bestMatch<R extends MatchRow>(item: MatchItem, rows: R[], min = MATCH_MIN): { row: R; score: number } | null {
  let best: { row: R; score: number } | null = null;
  for (const row of rows) {
    const score = matchScore(item, row);
    if (score >= min && (!best || score > best.score)) best = { row, score };
  }
  return best;
}

/**
 * For the database: the starts of the item's meaningful words (a row's title must hold `need` of them to be worth
 * scoring), so a large table is narrowed in SQL. Only letters and digits, safe inside LIKE.
 */
export function likeWords(item: MatchItem): { starts: string[]; need: number } {
  const project = new Set(item.projectHint ? contentWords(item.projectHint) : []);
  const all = strong(item.text);
  const words = all.filter((w) => !project.has(w));
  const use = (words.length ? words : all).slice(0, 12);
  // A stem can end differently from the word (company, compani), so its last letter is left off; numbers stay whole.
  const starts = [...new Set(use.map((w) => (LATIN.test(w) ? w.slice(0, Math.max(2, Math.min(4, w.length - 1))) : w)))];
  return { starts, need: Math.max(1, starts.length - 1) };
}

/**
 * The status options that mean the task is over. As everywhere in the app (groupOf in lib/props/registry): the option's
 * "complete" group, and for an option without a group the last of several. An option without a group named like "Done"
 * counts too. An empty answer means the column gives no sign of completion.
 */
export function doneOptionIds(options: { id: string; name: string; group?: string }[]): string[] {
  const named = /^(done|completed?|closed|cancell?ed|shipped|resolved|archived)$/i;
  return options.filter((o, i) => (o.group ? o.group === "complete" : (i > 0 && i === options.length - 1) || named.test(o.name.trim()))).map((o) => o.id);
}
