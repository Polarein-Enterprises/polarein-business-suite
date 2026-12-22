import assert from "node:assert/strict";
import { test } from "node:test";
import { COOLDOWN_MS, decideVexa, probeVexa, startVexa, stopVexa, vexaCfg, type Probe, type Runner, type VexaInput } from "./vexa-stack";

const MIN = 60_000;
const base: VexaInput = { now: 1_000_000_000, cfg: { auto: true, startBeforeMs: 10 * MIN, stopIdleMs: 15 * MIN }, up: true, bots: 0, pbsActive: false, needSoon: false, needWithinIdle: false, idleSince: null, starting: false, lastFailAt: null };
const d = (o: Partial<VexaInput>) => decideVexa({ ...base, ...o });

test("off by default; needs VEXA_AUTO=1 and the API url", () => {
  assert.equal(vexaCfg({}).auto, false);
  assert.equal(vexaCfg({ VEXA_AUTO: "1" }).auto, false);
  assert.equal(vexaCfg({ VEXA_AUTO: "1", VEXA_API_URL: "http://x" }).auto, false, "VEXA_DIR has no default: without it auto stays off");
  const c = vexaCfg({ VEXA_AUTO: "1", VEXA_API_URL: "http://x", VEXA_DIR: "/srv/vexa", VEXA_START_BEFORE_MIN: "12" });
  assert.deepEqual([c.auto, c.startBeforeMs, c.stopIdleMs, c.dir], [true, 12 * MIN, 15 * MIN, "/srv/vexa"]);
  assert.equal(d({ cfg: { ...base.cfg, auto: false }, up: false, needSoon: true }).action, "hold");
});

test("starts when a meeting is due and Vexa is down; not when nothing is due", () => {
  assert.equal(d({ up: false, bots: null, needSoon: true }).action, "start");
  assert.equal(d({ up: false, bots: null }).action, "hold");
});

test("no start storm: one in flight, and a cooldown after a failure", () => {
  assert.equal(d({ up: false, bots: null, needSoon: true, starting: true }).action, "hold");
  const failed = base.now - 60_000;
  assert.equal(d({ up: false, bots: null, needSoon: true, lastFailAt: failed }).action, "hold");
  assert.equal(d({ up: false, bots: null, needSoon: true, lastFailAt: base.now - COOLDOWN_MS - 1 }).action, "start");
});

test("never stops with a bot in a call, a PBS bot, a due meeting, or when it can't tell", () => {
  const idle = base.now - 60 * MIN;
  for (const o of [{ bots: 1 }, { pbsActive: true }, { needWithinIdle: true }, { needSoon: true }, { bots: null }]) {
    const r = d({ idleSince: idle, ...o });
    assert.equal(r.action, "hold", JSON.stringify(o));
    assert.equal(r.idleSince, null);
  }
});

test("stops after 15 idle minutes, not before", () => {
  const first = d({});
  assert.deepEqual([first.action, first.idleSince], ["hold", base.now]);
  assert.equal(d({ now: base.now + 14 * MIN, idleSince: base.now }).action, "hold");
  assert.equal(d({ now: base.now + 15 * MIN, idleSince: base.now }).action, "stop");
});

test("probe: running bots counted; 5xx and network errors are down; 401 is up but unknown", async () => {
  const env = { VEXA_API_URL: "http://v", VEXA_API_KEY: "k" };
  const reply = (status: number, body: unknown = {}) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;
  assert.deepEqual(await probeVexa(env, reply(200, { running_bots: [{}, {}] })), { up: true, bots: 2 });
  assert.deepEqual(await probeVexa(env, reply(502)), { up: false, bots: null });
  assert.deepEqual(await probeVexa(env, reply(401)), { up: true, bots: null });
  assert.deepEqual(await probeVexa(env, (async () => { throw new Error("down"); }) as unknown as typeof fetch), { up: false, bots: null });
});

test("start: opens Docker when needed, runs compose up without build, waits for health; stop only stops", async () => {
  const cfg = vexaCfg({ VEXA_AUTO: "1", VEXA_API_URL: "http://v", VEXA_DIR: "/v" });
  const calls: string[] = [];
  let dockerUp = false;
  const run: Runner = async (cmd, args, o) => {
    calls.push(`${cmd} ${args.join(" ")}${o.cwd ? ` @${o.cwd}` : ""}`);
    if (cmd === "open") dockerUp = true;
    if (cmd === "colima") return { code: 1, out: "" };
    return { code: cmd === "docker" && args[0] === "info" && !dockerUp ? 1 : 0, out: "" };
  };
  let probes = 0;
  const probe = async (): Promise<Probe> => ({ up: ++probes >= 2, bots: 0 });
  await startVexa(cfg, { run, probe, wait: async () => undefined });
  assert.deepEqual(calls, ["docker info", "colima start", "open -a Docker", "docker info", "docker compose -p vexa-v012 -f docker-compose.yml up -d --no-build @/v/deploy/compose"]);
  assert.equal(probes, 2);
  calls.length = 0;
  await stopVexa(cfg, run);
  assert.deepEqual(calls, ["docker compose -p vexa-v012 -f docker-compose.yml stop @/v/deploy/compose"]);
  await assert.rejects(startVexa(cfg, { run: async () => ({ code: 1, out: "boom" }), probe, wait: async () => undefined, dockerWaitMs: 10_000 }), /Docker did not start/);
});

test("start: colima is tried first and open is not called when colima works", async () => {
  const cfg = vexaCfg({ VEXA_AUTO: "1", VEXA_API_URL: "http://v", VEXA_DIR: "/v" });
  const cmds: string[] = [];
  let up = false;
  const run: Runner = async (cmd, args) => {
    cmds.push(cmd);
    if (cmd === "colima") up = true;
    return { code: cmd === "docker" && args[0] === "info" && !up ? 1 : 0, out: "" };
  };
  await startVexa(cfg, { run, probe: async () => ({ up: true, bots: 0 }), wait: async () => undefined });
  assert.ok(cmds.includes("colima"));
  assert.ok(!cmds.includes("open"));
});
