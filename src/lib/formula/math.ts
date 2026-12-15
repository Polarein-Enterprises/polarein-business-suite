/*
 * The maths functions of the formula language (trig, logs, combinatorics, statistics, finance, numeric calculus,
 * lists of numbers). Merged into FUNCS at the bottom of functions.ts; kept here so functions.ts stays readable.
 * No eval: numeric calculus (derivative, integrate, solve, bisect) calls the formula's own lambda, `current` being x,
 * under a per-run work budget (see eval.ts), and every loop here has a hard cap.
 */
import { aggregate, arr, B, checkNum, fail, LIST_CAP, listFn, lam, list, N, nums, num, opt, p, ret, numFn, type Cx, type Fn, type FValue } from "./functions";

type Lambda = (current: FValue, index: number) => FValue;
const fnum = (f: Lambda, x: number, name: string): number => {
  const v = f(x, 0);
  return typeof v === "number" ? v : v === null ? 0 : fail(`${name}: the expression must give a number, but gave ${typeof v}.`);
};
const sortedNums = (xs: number[]) => [...xs].sort((a, b) => a - b);
const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
const int = (v: FValue, fn: string, max = Number.MAX_SAFE_INTEGER): number => {
  const n = num(v, fn);
  if (!Number.isInteger(n) || n < 0) return fail(`${fn} needs a whole number of 0 or more.`);
  return n > max ? fail(`${fn} can't take a number above ${max}.`) : n;
};
const variance = (xs: number[], sample: boolean, fn: string): number => {
  if (xs.length < (sample ? 2 : 1)) return fail(`${fn} needs at least ${sample ? 2 : 1} number${sample ? "s" : ""}.`);
  const m = sum(xs) / xs.length;
  return sum(xs.map((x) => (x - m) ** 2)) / (xs.length - (sample ? 1 : 0));
};
const gcd2 = (a: number, b: number): number => {
  a = Math.abs(Math.trunc(a));
  b = Math.abs(Math.trunc(b));
  while (b) [a, b] = [b, a % b];
  return a;
};
const choose = (n: number, k: number): number => {
  k = Math.min(k, n - k);
  let r = 1;
  for (let i = 1; i <= k; i++) r = (r * (n - k + i)) / i;
  return Math.round(r);
};
/** Rounds half away from zero to `d` decimals (negative d rounds to tens, hundreds…), avoiding 1.005 → 1. */
export function roundTo(x: number, d: number): number {
  const s = Math.sign(x), a = Math.abs(x);
  if (/e/.test(String(a)) || d > 15 || d < -15) {
    const k = 10 ** d;
    return (s * Math.round(a * k)) / k;
  }
  return s * Number(`${Math.round(Number(`${a}e${d}`))}e${-d}`);
}
const rateGuard = (r: number) => (r <= -1 ? fail("The rate must be above -1 (-100%).") : r);

/** Excel conventions: money out is negative. type 1 = payments at the start of each period. */
const fvOf = (r: number, n: number, pay: number, pv: number, t: number) => (r === 0 ? -(pv + pay * n) : -(pv * (1 + r) ** n + (pay * (1 + r * t) * ((1 + r) ** n - 1)) / r));
const pvOf = (r: number, n: number, pay: number, fv: number, t: number) => (r === 0 ? -(fv + pay * n) : -(fv + (pay * (1 + r * t) * ((1 + r) ** n - 1)) / r) / (1 + r) ** n);
const pmtOf = (r: number, n: number, pv: number, fv: number, t: number) => {
  if (n === 0) return fail("pmt needs at least one period.");
  return r === 0 ? -(pv + fv) / n : -(fv + pv * (1 + r) ** n) / (((1 + r * t) * ((1 + r) ** n - 1)) / r);
};
const npvOf = (r: number, flows: number[]) => flows.reduce((s, c, i) => s + c / (1 + r) ** (i + 1), 0);

const root = (f: Lambda, name: string, guess: number, tol: number): number => {
  let x = guess;
  for (let i = 0; i < 100; i++) {
    const y = fnum(f, x, name);
    if (Math.abs(y) <= tol) return x;
    const h = 1e-6 * Math.max(1, Math.abs(x));
    const d = (fnum(f, x + h, name) - fnum(f, x - h, name)) / (2 * h);
    if (!Number.isFinite(d) || d === 0) return fail(`${name} got stuck at ${x}: the slope there is flat. Try another starting guess.`);
    const next = x - y / d;
    if (!Number.isFinite(next)) return fail(`${name} ran off to infinity. Try another starting guess.`);
    if (Math.abs(next - x) <= 1e-14 * Math.max(1, Math.abs(x))) return next;
    x = next;
  }
  return fail(`${name} didn't settle on an answer in 100 steps. Try another starting guess.`);
};

export function buildMath(): Record<string, Fn> {
  const trig = (help: string, f: (n: number) => number) => numFn(help, f);
  const two = (name: string, help: string, f: (a: number, b: number) => number): Fn => ({
    params: [p("a", "number"), p("b", "number")],
    help,
    returns: ret(N),
    impl: ([a, b]) => checkNum(f(num(a, name), num(b, name))),
  });
  const f2 = (name: string, help: string, f: (xs: number[]) => number): Fn => ({ params: [p("numbers", "number", "list")], variadic: true, help, returns: ret(N), impl: (a) => f(nums(a, name)) });
  const finance3 = (name: string, help: string, params: string[], f: (a: number[]) => number): Fn => ({
    params: params.map((n, i) => (i < 3 ? p(n, "number") : opt(n, "number"))),
    help,
    returns: ret(N),
    impl: (a) => checkNum(f(a.map((v: FValue, i: number) => (v === undefined || v === null ? 0 : num(v, name))).concat(Array(5).fill(0)))),
  });

  return {
    /* trigonometry (radians) */
    sin: trig("sin(angle): the sine of an angle in radians.", Math.sin),
    cos: trig("cos(angle): the cosine of an angle in radians.", Math.cos),
    tan: trig("tan(angle): the tangent of an angle in radians.", Math.tan),
    asin: trig("asin(x): the angle in radians whose sine is x (x from -1 to 1).", Math.asin),
    acos: trig("acos(x): the angle in radians whose cosine is x (x from -1 to 1).", Math.acos),
    atan: trig("atan(x): the angle in radians whose tangent is x.", Math.atan),
    atan2: two("atan2", "atan2(y, x): the angle in radians of the point (x, y), from -π to π.", Math.atan2),
    sinh: trig("sinh(x): the hyperbolic sine.", Math.sinh),
    cosh: trig("cosh(x): the hyperbolic cosine.", Math.cosh),
    tanh: trig("tanh(x): the hyperbolic tangent.", Math.tanh),
    asinh: trig("asinh(x): the inverse hyperbolic sine.", Math.asinh),
    acosh: trig("acosh(x): the inverse hyperbolic cosine (x of 1 or more).", Math.acosh),
    atanh: trig("atanh(x): the inverse hyperbolic tangent (x between -1 and 1).", Math.atanh),
    degrees: trig("degrees(radians): radians as degrees.", (r) => (r * 180) / Math.PI),
    radians: trig("radians(degrees): degrees as radians, as in sin(radians(30)) = 0.5.", (d) => (d * Math.PI) / 180),

    /* logs, roots and rounding */
    log: {
      params: [p("number", "number"), opt("base", "number")],
      help: "log(number, base): the logarithm in any base (10 when left out).",
      returns: ret(N),
      impl: ([a, b]) => (a === null ? null : checkNum(b == null ? Math.log10(num(a, "log")) : Math.log(num(a, "log")) / Math.log(num(b, "log")))),
    },
    trunc: numFn("trunc(number): drops the decimals, so trunc(-2.7) = -2.", Math.trunc),
    roundTo: {
      params: [p("number", "number"), opt("decimals", "number")],
      help: "roundTo(number, decimals): rounds half away from zero; negative decimals round to tens, hundreds…, as in roundTo(1234, -2) = 1200.",
      returns: ret(N),
      impl: ([a, d]) => (a === null ? null : checkNum(roundTo(num(a, "roundTo"), d == null ? 0 : Math.trunc(num(d, "roundTo"))))),
    },
    hypot: f2("hypot", "hypot(a, b, …): the length of the hypotenuse, √(a² + b² + …).", (xs) => checkNum(Math.hypot(...xs))),
    clamp: {
      params: [p("number", "number"), p("min", "number"), p("max", "number")],
      help: "clamp(number, min, max): keeps a number between min and max.",
      returns: ret(N),
      impl: ([x, lo, hi]) => {
        const a = num(lo, "clamp"), b = num(hi, "clamp");
        return a > b ? fail("clamp: min is larger than max.") : Math.min(b, Math.max(a, num(x, "clamp")));
      },
    },
    lerp: {
      params: [p("a", "number"), p("b", "number"), p("t", "number")],
      help: "lerp(a, b, t): the point t of the way from a to b (t = 0 is a, 1 is b).",
      returns: ret(N),
      impl: ([a, b, t]) => checkNum(num(a, "lerp") + (num(b, "lerp") - num(a, "lerp")) * num(t, "lerp")),
    },
    mapRange: {
      params: [p("x", "number"), p("fromMin", "number"), p("fromMax", "number"), p("toMin", "number"), p("toMax", "number")],
      help: "mapRange(x, fromMin, fromMax, toMin, toMax): moves x from one range to another, as in mapRange(5, 0, 10, 0, 100) = 50.",
      returns: ret(N),
      impl: ([x, a, b, c, d]) => {
        const lo = num(a, "mapRange"), hi = num(b, "mapRange");
        if (lo === hi) return fail("mapRange: fromMin and fromMax are the same.");
        return checkNum(num(c, "mapRange") + ((num(x, "mapRange") - lo) / (hi - lo)) * (num(d, "mapRange") - num(c, "mapRange")));
      },
    },
    percent: {
      params: [p("part", "number"), p("whole", "number")],
      help: "percent(part, whole): part as a percentage of whole, as in percent(25, 200) = 12.5.",
      returns: ret(N),
      impl: ([a, b]) => (num(b, "percent") === 0 ? fail("Can't divide by zero.") : checkNum((num(a, "percent") / num(b, "percent")) * 100)),
    },
    percentOf: two("percentOf", "percentOf(percent, whole): the share of whole, as in percentOf(18, 500) = 90.", (a, b) => (a * b) / 100),
    percentChange: {
      params: [p("from", "number"), p("to", "number")],
      help: "percentChange(from, to): how much a number went up or down, in percent, as in percentChange(80, 100) = 25.",
      returns: ret(N),
      impl: ([a, b]) => (num(a, "percentChange") === 0 ? fail("percentChange can't start from 0.") : checkNum(((num(b, "percentChange") - num(a, "percentChange")) / Math.abs(num(a, "percentChange"))) * 100)),
    },

    /* whole numbers */
    factorial: {
      params: [p("n", "number")],
      help: "factorial(n): n × (n−1) × … × 1, for whole n up to 170.",
      returns: ret(N),
      impl: ([n]) => {
        let r = 1;
        for (let i = 2; i <= int(n, "factorial", 170); i++) r *= i;
        return r;
      },
    },
    gcd: f2("gcd", "gcd(a, b, …): the greatest common divisor.", (xs) => xs.reduce(gcd2, 0)),
    lcm: f2("lcm", "lcm(a, b, …): the least common multiple.", (xs) =>
      checkNum(xs.reduce((l, x) => (l === 0 || x === 0 ? 0 : (Math.abs(l * Math.trunc(x)) / gcd2(l, x))), 1)),
    ),
    combin: {
      params: [p("n", "number"), p("k", "number")],
      help: "combin(n, k): ways to choose k of n things, order not mattering (nCr).",
      returns: ret(N),
      impl: ([n, k]) => {
        const a = int(n, "combin", 1000), b = int(k, "combin", 1000);
        return b > a ? fail("combin: k can't be larger than n.") : checkNum(choose(a, b));
      },
    },
    permut: {
      params: [p("n", "number"), p("k", "number")],
      help: "permut(n, k): ways to pick k of n things in order (nPr).",
      returns: ret(N),
      impl: ([n, k]) => {
        const a = int(n, "permut", 1000), b = int(k, "permut", 1000);
        if (b > a) return fail("permut: k can't be larger than n.");
        let r = 1;
        for (let i = 0; i < b; i++) r *= a - i;
        return checkNum(r);
      },
    },
    isPrime: {
      params: [p("n", "number")],
      help: "isPrime(n): true when n is a prime number (up to 1e15).",
      returns: ret(B),
      impl: ([v]) => {
        const n = int(v, "isPrime", 1e15);
        if (n < 2) return false;
        if (n < 4) return true;
        if (n % 2 === 0 || n % 3 === 0) return false;
        for (let i = 5; i * i <= n; i += 6) if (n % i === 0 || n % (i + 2) === 0) return false;
        return true;
      },
    },
    random: { params: [], volatile: true, help: "random(): a random number from 0 up to (not including) 1. Changes each time the page recalculates.", returns: ret(N), impl: () => Math.random() },
    randomBetween: {
      params: [p("min", "number"), p("max", "number")],
      volatile: true,
      help: "randomBetween(min, max): a random whole number from min to max, both included.",
      returns: ret(N),
      impl: ([a, b]) => {
        const lo = Math.ceil(num(a, "randomBetween")), hi = Math.floor(num(b, "randomBetween"));
        return lo > hi ? fail("randomBetween: min is larger than max.") : lo + Math.floor(Math.random() * (hi - lo + 1));
      },
    },

    /* statistics */
    product: f2("product", "product(a, b, …): the numbers multiplied together.", (xs) => checkNum(xs.reduce((s, x) => s * x, 1))),
    count: {
      params: [p("values")],
      variadic: true,
      help: "count(a, b, …): how many values are not empty. Lists count item by item.",
      returns: ret(N),
      impl: (a) => {
        const n = (v: FValue): number => (Array.isArray(v) ? v.reduce<number>((s, x) => s + n(x), 0) : v === null ? 0 : 1);
        return n(a);
      },
    },
    countIf: listFn("countIf(list, condition): how many items match, as in countIf([1, 5, 9], current > 3) = 2.", ret(N), (xs, f) => xs.filter((x, i) => f(x, i) === true).length),
    sumIf: listFn("sumIf(list, condition): the total of the items that match.", ret(N), (xs, f) => checkNum(sum(xs.filter((x, i) => f(x, i) === true).map((x) => num(x, "sumIf"))))),
    averageIf: listFn("averageIf(list, condition): the average of the items that match, or empty when none do.", ret(N), (xs, f) => {
      const hit = xs.filter((x, i) => f(x, i) === true).map((x) => num(x, "averageIf"));
      return hit.length ? checkNum(sum(hit) / hit.length) : null;
    }),
    variance: f2("variance", "variance(a, b, …): the sample variance (divides by n − 1).", (xs) => checkNum(variance(xs, true, "variance"))),
    variancep: f2("variancep", "variancep(a, b, …): the population variance (divides by n).", (xs) => checkNum(variance(xs, false, "variancep"))),
    stdev: f2("stdev", "stdev(a, b, …): the sample standard deviation.", (xs) => Math.sqrt(variance(xs, true, "stdev"))),
    stdevp: f2("stdevp", "stdevp(a, b, …): the population standard deviation.", (xs) => Math.sqrt(variance(xs, false, "stdevp"))),
    mode: aggregate("mode(a, b, …): the most common number (the smallest when tied).", (xs) => {
      if (!xs.length) return null;
      const c = new Map<number, number>();
      for (const x of xs) c.set(x, (c.get(x) ?? 0) + 1);
      return [...c].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0][0];
    }),
    range: aggregate("range(a, b, …): the largest number minus the smallest.", (xs) => (xs.length ? Math.max(...xs) - Math.min(...xs) : null)),
    percentile: {
      params: [p("list", "list"), p("percent", "number")],
      help: "percentile(list, percent): the value below which that percent of the list falls (0–100), between neighbours.",
      returns: ret(N),
      impl: ([xs, q]) => {
        const s = sortedNums(nums([xs], "percentile")), pc = num(q, "percentile");
        if (!s.length) return null;
        if (pc < 0 || pc > 100) return fail("percentile: percent must be from 0 to 100.");
        const at = ((s.length - 1) * pc) / 100, lo = Math.floor(at);
        return s[lo] + (s[Math.min(lo + 1, s.length - 1)] - s[lo]) * (at - lo);
      },
    },
    correl: {
      params: [p("xs", "list"), p("ys", "list")],
      help: "correl(xs, ys): the correlation of two lists, from -1 to 1.",
      returns: ret(N),
      impl: ([a, b]) => {
        const x = nums([a], "correl"), y = nums([b], "correl");
        if (x.length !== y.length || x.length < 2) return fail("correl needs two lists of the same length, with at least 2 numbers.");
        const mx = sum(x) / x.length, my = sum(y) / y.length;
        const sxy = sum(x.map((v, i) => (v - mx) * (y[i] - my))), sx = Math.sqrt(sum(x.map((v) => (v - mx) ** 2))), sy = Math.sqrt(sum(y.map((v) => (v - my) ** 2)));
        return sx === 0 || sy === 0 ? fail("correl: one of the lists doesn't vary.") : checkNum(sxy / (sx * sy));
      },
    },

    /* lists of numbers */
    cumulativeSum: {
      params: [p("list", "list")],
      help: "cumulativeSum(list): the running total, as in cumulativeSum([1, 2, 3]) = [1, 3, 6].",
      returns: ret(list(N)),
      impl: ([xs]) => {
        let s = 0;
        return nums([xs], "cumulativeSum").map((x) => (s += x));
      },
    },
    sequence: {
      params: [p("start", "number"), p("end", "number"), opt("step", "number")],
      help: `sequence(start, end, step): the numbers from start to end, both included, as in sequence(1, 5) = [1, 2, 3, 4, 5]. Up to ${LIST_CAP} numbers.`,
      returns: ret(list(N)),
      impl: ([a, b, s]) => {
        const start = num(a, "sequence"), end = num(b, "sequence"), step = s == null ? 1 : num(s, "sequence");
        if (step === 0) return fail("sequence: step can't be 0.");
        if ((end - start) * step < 0) return [];
        const n = Math.floor((end - start) / step + 1e-9) + 1;
        if (n > LIST_CAP) return fail(`sequence would make ${n} numbers; the limit is ${LIST_CAP}. Use a bigger step.`);
        return Array.from({ length: n }, (_, i) => roundTo(start + i * step, 12));
      },
    },
    linspace: {
      params: [p("start", "number"), p("end", "number"), p("count", "number")],
      help: `linspace(start, end, count): count evenly spaced numbers from start to end, both included. Up to ${LIST_CAP}.`,
      returns: ret(list(N)),
      impl: ([a, b, c]) => {
        const start = num(a, "linspace"), end = num(b, "linspace"), n = int(c, "linspace", LIST_CAP);
        if (n === 0) return [];
        return Array.from({ length: n }, (_, i) => (n === 1 ? start : start + ((end - start) * i) / (n - 1)));
      },
    },
    dot: {
      params: [p("a", "list"), p("b", "list")],
      help: "dot(a, b): the dot product of two lists of the same length, as in dot([1, 2], [3, 4]) = 11.",
      returns: ret(N),
      impl: ([a, b]) => {
        const x = nums([a], "dot"), y = nums([b], "dot");
        return x.length !== y.length ? fail(`dot needs lists of the same length, but got ${x.length} and ${y.length}.`) : checkNum(sum(x.map((v, i) => v * y[i])));
      },
    },
    polynomial: {
      params: [p("coefficients", "list"), p("x", "number")],
      help: "polynomial(coefficients, x): evaluates a polynomial, highest power first, as in polynomial([2, 0, -1], 3) = 2x² − 1 at 3 = 17.",
      returns: ret(N),
      impl: ([c, x]) => checkNum(nums([c], "polynomial").reduce((acc, k) => acc * num(x, "polynomial") + k, 0)),
    },

    /* finance (money you pay out is negative, as in a spreadsheet; rate is per period, 0.05 = 5%) */
    compound: {
      params: [p("principal", "number"), p("rate", "number"), p("years", "number"), opt("timesPerYear", "number")],
      help: "compound(principal, rate, years, timesPerYear): the amount after compound interest, as in compound(1000, 0.05, 10, 12). timesPerYear is 1 when left out.",
      returns: ret(N),
      impl: ([pr, r, y, n]) => {
        const k = n == null ? 1 : num(n, "compound");
        return k <= 0 ? fail("compound: timesPerYear must be above 0.") : checkNum(num(pr, "compound") * (1 + num(r, "compound") / k) ** (k * num(y, "compound")));
      },
    },
    fv: finance3("fv", "fv(rate, periods, payment, present, type): the future value of regular payments and a starting amount. type 1 pays at the start of each period.", ["rate", "periods", "payment", "present", "type"], ([r, n, pay, pv, t]) => fvOf(rateGuard(r), n, pay, pv, t)),
    pv: finance3("pv", "pv(rate, periods, payment, future, type): the present value of regular payments and a future amount.", ["rate", "periods", "payment", "future", "type"], ([r, n, pay, fv, t]) => pvOf(rateGuard(r), n, pay, fv, t)),
    pmt: finance3("pmt", "pmt(rate, periods, present, future, type): the regular payment for a loan, as in pmt(0.07/12, 60, 20000) = -396.02.", ["rate", "periods", "present", "future", "type"], ([r, n, pv, fv, t]) => pmtOf(rateGuard(r), n, pv, fv, t)),
    npv: {
      params: [p("rate", "number"), p("cashflows", "number", "list")],
      variadic: true,
      help: "npv(rate, cashflow1, cashflow2, …): the net present value of cash flows that arrive at the end of each period. Takes a list too.",
      returns: ret(N),
      impl: ([r, ...flows]) => checkNum(npvOf(rateGuard(num(r, "npv")), nums(flows, "npv"))),
    },
    irr: {
      params: [p("cashflows", "list"), opt("guess", "number")],
      help: "irr(cashflows, guess): the rate that makes the net present value of the cash flows 0. The first flow is usually negative.",
      returns: ret(N),
      impl: ([c, g]) => {
        const flows = nums([c], "irr");
        if (!flows.some((x) => x > 0) || !flows.some((x) => x < 0)) return fail("irr needs at least one positive and one negative cash flow.");
        const f = (r: number) => flows.reduce((s, x, i) => s + x / (1 + r) ** i, 0);
        let r = g == null ? 0.1 : num(g, "irr");
        for (let i = 0; i < 100; i++) {
          const h = 1e-7, d = (f(r + h) - f(r - h)) / (2 * h), next = r - f(r) / d;
          if (!Number.isFinite(next) || next <= -1) break;
          if (Math.abs(next - r) < 1e-12) return next;
          r = next;
        }
        let lo = -0.999999, hi = 1000;
        if (f(lo) * f(hi) > 0) return fail("irr couldn't find a rate. Check the cash flows or try a guess.");
        for (let i = 0; i < 200; i++) {
          const mid = (lo + hi) / 2;
          if (f(lo) * f(mid) <= 0) hi = mid;
          else lo = mid;
        }
        return (lo + hi) / 2;
      },
    },

    /* numeric calculus: the expression uses `current` for x, as in integrate(current ^ 2, 0, 3) */
    derivative: {
      params: [lam("expression"), p("x", "number")],
      help: "derivative(expression, x): the slope of an expression of current at x, as in derivative(current ^ 2, 3) = 6.",
      returns: ret(N),
      impl: ([f, x0]) => {
        const x = num(x0, "derivative"), h = 1e-3 * Math.max(1, Math.abs(x));
        const g = (t: number) => fnum(f, t, "derivative");
        return checkNum((-g(x + 2 * h) + 8 * g(x + h) - 8 * g(x - h) + g(x - 2 * h)) / (12 * h));
      },
    },
    integrate: {
      params: [lam("expression"), p("from", "number"), p("to", "number"), opt("steps", "number")],
      help: "integrate(expression, from, to, steps): the area under an expression of current between two numbers (Simpson's rule, 200 steps; up to 2000), as in integrate(sin(current), 0, pi()) = 2.",
      returns: ret(N),
      impl: ([f, a0, b0, s]) => {
        const a = num(a0, "integrate"), b = num(b0, "integrate");
        let n = s == null ? 200 : Math.trunc(num(s, "integrate"));
        if (n < 2 || n > 2000) return fail("integrate: steps must be from 2 to 2000.");
        if (n % 2) n++;
        const h = (b - a) / n, g = (t: number) => fnum(f, t, "integrate");
        let acc = g(a) + g(b);
        for (let i = 1; i < n; i++) acc += g(a + i * h) * (i % 2 ? 4 : 2);
        return checkNum((acc * h) / 3);
      },
    },
    solve: {
      params: [lam("expression"), p("guess", "number")],
      help: "solve(expression, guess): a number where the expression of current is 0, found by Newton's method from the guess, as in solve(current ^ 2 - 2, 1) = 1.41421… Stops after 100 steps.",
      returns: ret(N),
      impl: ([f, g]) => checkNum(root(f, "solve", num(g, "solve"), 1e-12)),
    },
    bisect: {
      params: [lam("expression"), p("low", "number"), p("high", "number")],
      help: "bisect(expression, low, high): a number between low and high where the expression of current is 0. The expression must change sign between them. Slower than solve but sure.",
      returns: ret(N),
      impl: ([f, a0, b0]) => {
        let lo = num(a0, "bisect"), hi = num(b0, "bisect");
        const g = (t: number) => fnum(f, t, "bisect");
        let flo = g(lo);
        if (flo === 0) return lo;
        if (g(hi) === 0) return hi;
        if (flo * g(hi) > 0) return fail("bisect: the expression has the same sign at low and high, so there may be no root between them.");
        for (let i = 0; i < 200 && hi - lo > 1e-14 * Math.max(1, Math.abs(lo)); i++) {
          const mid = (lo + hi) / 2, fm = g(mid);
          if (fm === 0) return mid;
          if (flo * fm < 0) hi = mid;
          else (lo = mid), (flo = fm);
        }
        return (lo + hi) / 2;
      },
    },
  };
}

/** Table access for page calculations; the page supplies cx.tables with only what the viewer may read. */
export function buildPage(): Record<string, Fn> {
  const tables = (cx: Cx) => cx.tables ?? fail("Tables can be read in page calculations only.");
  return {
    column: {
      params: [p("table", "text"), p("property", "text")],
      pageOnly: true,
      help: 'column(table, property): the values of one column of a table, as a list, as in sum(column("Expenses", "Amount")). Only tables you can open.',
      returns: ret(list({ k: "any" })),
      impl: ([t, c], cx) => tables(cx).column(String(t ?? ""), String(c ?? "")),
    },
    rowCount: {
      params: [p("table", "text")],
      pageOnly: true,
      help: 'rowCount(table): how many rows a table has, as in rowCount("Expenses").',
      returns: ret(N),
      impl: ([t], cx) => tables(cx).rows(String(t ?? "")),
    },
  };
}
