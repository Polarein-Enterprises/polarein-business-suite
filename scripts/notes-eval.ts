/*
 * 7.3 the meeting notes harness (docs/meetings/EVAL.md). It never calls an API and needs no key.
 *   pnpm exec tsx scripts/notes-eval.ts requests <dir>   writes <dir>/<fixture>.request.txt: what the app would send
 *   pnpm exec tsx scripts/notes-eval.ts score <dir>      reads <dir>/<fixture>.answer.json, prints a table, exit 1 below the bars
 * An answer file is the submit_meeting_notes tool input as JSON, written by whatever answered the request.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { loadFixtures, requestText, scoreAnswer } from "../src/lib/meetings/eval/fixtures";
import { failures, THRESHOLDS, totals, type FixtureScore } from "../src/lib/meetings/eval/score";
import { changeCounts } from "../src/lib/meetings/verify";

const [cmd, dir] = process.argv.slice(2);
if (!["requests", "score"].includes(cmd) || !dir) {
  console.error("usage: tsx scripts/notes-eval.ts requests <dir> | score <dir>");
  process.exit(2);
}
const fixtures = loadFixtures();

if (cmd === "requests") {
  mkdirSync(dir, { recursive: true });
  for (const f of fixtures) writeFileSync(path.join(dir, `${f.id}.request.txt`), requestText(f));
  console.log(`${fixtures.length} requests written to ${dir}. Answer each as <fixture>.answer.json in the same folder, then run "score".`);
} else {
  const pct = (ok: number, of: number) => (of ? `${ok}/${of}` : "-");
  const rows: string[][] = [["fixture", "tasks tp/fp/fn", "owner", "due", "project", "decisions tp/fp/fn", "cited", "forbidden", "banned", "check"]];
  const scores: FixtureScore[] = [];
  const problems: string[] = [];
  for (const f of fixtures) {
    const file = path.join(dir, `${f.id}.answer.json`);
    if (!existsSync(file)) {
      problems.push(`${f.id}: no answer file`);
      continue;
    }
    try {
      const { score: s, changes } = scoreAnswer(f, JSON.parse(readFileSync(file, "utf8")));
      scores.push(s);
      // What the app's own check changed in this answer: counts only.
      const check = Object.entries(changeCounts(changes)).map(([k, n]) => `${k} ${n}`).join(", ") || "-";
      rows.push([f.id, `${s.actions.tp}/${s.actions.fp}/${s.actions.fn}`, pct(s.owner.ok, s.owner.of), pct(s.due.ok, s.due.of), pct(s.project.ok, s.project.of), `${s.decisions.tp}/${s.decisions.fp}/${s.decisions.fn}`, pct(s.citations.ok, s.citations.of), String(s.forbidden), String(s.banned), check]);
    } catch (e) {
      problems.push(`${f.id}: ${(e as Error).message}`);
    }
  }
  const width = rows[0].map((_, i) => Math.max(...rows.map((r) => r[i].length)));
  for (const r of rows) console.log(r.map((c, i) => c.padEnd(width[i])).join("  "));
  if (!scores.length) {
    console.log(`\nFAILED: nothing to score.\n${problems.map((x) => `  ${x}`).join("\n")}`);
    process.exit(1);
  }
  const m = totals(scores);
  const bar = (k: keyof typeof THRESHOLDS) => THRESHOLDS[k];
  console.log(`\nTotals over ${scores.length} of ${fixtures.length} fixtures (the bar in brackets):`);
  console.log(`  tasks      precision ${m.actionPrecision.toFixed(2)}  recall ${m.actionRecall.toFixed(2)}  F1 ${m.actionF1.toFixed(2)} (${bar("actionF1")})`);
  console.log(`  owner ${m.ownerAccuracy.toFixed(2)} (${bar("ownerAccuracy")})  due date ${m.dueAccuracy.toFixed(2)} (${bar("dueAccuracy")})  project ${m.projectAccuracy.toFixed(2)} (${bar("projectAccuracy")})`);
  console.log(`  decisions  precision ${m.decisionPrecision.toFixed(2)} (${bar("decisionPrecision")})  recall ${m.decisionRecall.toFixed(2)} (${bar("decisionRecall")})`);
  console.log(`  citations ${m.citationAccuracy.toFixed(2)} (${bar("citationAccuracy")})  forbidden claims ${m.forbidden} (at most ${bar("forbiddenMax")})  banned wording ${m.banned} (at most ${bar("bannedMax")})`);
  const failed = [...problems, ...failures(m)];
  if (failed.length) {
    console.log(`\nFAILED:\n${failed.map((x) => `  ${x}`).join("\n")}`);
    process.exit(1);
  }
  console.log("\nPASSED");
}
