/*
 * Runs parse-worker.cjs for one uploaded file, with a memory and a time limit, and only a few at once: two in the whole server,
 * one of them per organisation, with two more of that organisation waiting. Public-form uploads are counted on their own and
 * take at most one place in all, so strangers can't use up anybody's. A child process, not a worker thread: a process-wide
 * --max-old-space-size (often set in NODE_OPTIONS) silently overrides a thread's resourceLimits, and a child's own flag holds.
 * It also gets none of the server's environment (keys, database). No "server-only" import so the node:test can load it.
 */
import { fork } from "node:child_process";
import path from "node:path";

/** The worker was stopped (memory or time) or could not read the file. */
export class ParseStopped extends Error {}
export const BUSY = "Too many files are being read right now. Try again in a minute.";
/** No place to read it in: the file may be fine, and the caller says so. */
export class ParseBusy extends ParseStopped {
  constructor() {
    super(BUSY);
  }
}

/** Whose file it is. `form`: sent to a public form, maybe by a stranger. */
export type Who = { org: string; form?: boolean };

// ponytail: the heap limit doesn't count buffers or WASM memory (libheif); the zip and pixel limits bound those, times AT_ONCE.
const AT_ONCE = 2;
const FORMS_AT_ONCE = 1;
const PER_ORG_WAITING = 2;
const WAITING = 8; // in all, members and forms counted apart
export const PARSE_LIMITS = { timeoutMs: 30_000, heapMb: 512 };

type Waiter = Who & { key: string; start: () => void };
// On globalThis: the app's bundles each get their own copy of this module, and the limit is for the process.
export type Turns = { running: (Who & { key: string })[]; queue: Waiter[] };
const g = globalThis as { pbsParse?: Turns };
const state = (g.pbsParse ??= { running: [], queue: [] });

const free = (state: Turns, w: Who & { key: string }) =>
  state.running.length < AT_ONCE && !state.running.some((r) => r.key === w.key) && (!w.form || state.running.filter((r) => r.form).length < FORMS_AT_ONCE);

export function parseInWorker<T>(task: { kind: "xlsx" | "heic" | "csv" } & Record<string, unknown>, limits = PARSE_LIMITS, who: Who = { org: "" }): Promise<T> {
  return inTurn(state, who, () => run<T>(task, limits));
}

/** Runs `job` when its organisation has a place: the limits above, kept per `state`. Throws ParseBusy past the waiting places. */
export async function inTurn<T>(state: Turns, who: Who, job: () => Promise<T>): Promise<T> {
  const me = { ...who, key: `${who.form ? "form" : "member"}:${who.org}` };
  if (free(state, me)) state.running.push(me);
  else {
    if (state.queue.filter((w) => w.key === me.key).length >= PER_ORG_WAITING || state.queue.filter((w) => !w.form === !who.form).length >= WAITING) throw new ParseBusy();
    await new Promise<void>((start) => state.queue.push({ ...me, start })); // the one that finishes puts it in `running`
  }
  try {
    return await job();
  } finally {
    state.running.splice(state.running.findIndex((r) => r.key === me.key), 1);
    for (let i = 0; i < state.queue.length; ) {
      const w = state.queue[i];
      if (!free(state, w)) i++;
      else {
        state.queue.splice(i, 1);
        state.running.push(w);
        w.start();
      }
    }
  }
}

function run<T>(task: object, { timeoutMs, heapMb }: typeof PARSE_LIMITS): Promise<T> {
  // From the app's folder, and hidden from the bundler: the file ships as it is (the Dockerfile copies the whole app).
  const file = path.join(/* turbopackIgnore: true */ process.cwd(), "src", "server", "parse-worker.cjs");
  const child = fork(/* turbopackIgnore: true */ file, [], {
    execArgv: [`--max-old-space-size=${heapMb}`],
    env: { PATH: process.env.PATH, NODE_ENV: process.env.NODE_ENV },
    serialization: "advanced", // bytes go across as bytes
    stdio: ["ignore", "ignore", "ignore", "ipc"],
  });
  return new Promise<T>((resolve, reject) => {
    const stop = () => reject(new ParseStopped("stopped"));
    const timer = setTimeout(stop, timeoutMs);
    child.once("exit", () => clearTimeout(timer));
    child.on("message", (m: { ok?: T; failed?: boolean }) => (m.failed ? stop() : resolve(m.ok as T)));
    child.on("error", stop);
    child.on("exit", () => stop()); // out of memory ends here; no effect once answered
    child.send(task, (e) => e && stop());
  }).finally(() => {
    child.kill("SIGKILL");
    child.removeAllListeners("message");
  });
}
