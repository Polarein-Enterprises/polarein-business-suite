// Speaker clustering and voice-profile matching on sherpa 3D-Speaker embeddings. Pure maths, no I/O.
// Live: SpeakerClusters assigns each VAD segment to the nearest running speaker (cosine), or opens a new one.
// Same speaker scores ~0.75-0.9, different speakers ~0.2-0.35 on this model, so the default threshold sits between.

export const LIVE_THRESHOLD = (env = process.env) => Number(env.SPEAKER_LIVE_THRESHOLD) || 0.5;
export const VOICE_MATCH_THRESHOLD = (env = process.env) => Number(env.VOICE_MATCH_THRESHOLD) || 0.55;

export function cosine(a: ArrayLike<number>, b: ArrayLike<number>): number {
  let d = 0, x = 0, y = 0;
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) (d += a[i] * b[i]), (x += a[i] * a[i]), (y += b[i] * b[i]);
  return x && y ? d / Math.sqrt(x * y) : 0;
}

const unit = (v: ArrayLike<number>) => {
  const n = Math.sqrt(Array.from(v).reduce((s, x) => s + x * x, 0)) || 1;
  return Array.from(v, (x) => x / n);
};

/** Mean of embeddings (each normalised first), e.g. several enrolment windows -> one profile vector. */
export function meanEmbedding(embs: ArrayLike<number>[]): number[] {
  const acc = new Array<number>(embs[0].length).fill(0);
  for (const e of embs) unit(e).forEach((x, i) => (acc[i] += x));
  return unit(acc);
}

export type Assigned = { label: string; sim: number; isNew: boolean };

export class SpeakerClusters {
  private sums: { sum: number[]; weightMs: number }[] = [];
  private last = -1;
  constructor(private threshold = LIVE_THRESHOLD(), private shortMs = 2000) {}

  /**
   * `emb` null (segment too short to embed) -> the previous speaker. A short segment (< 2 s) has a noisy embedding, so it
   * joins its nearest speaker even below the threshold instead of opening a new one.
   */
  assign(emb: ArrayLike<number> | null, durMs: number): Assigned {
    if (!emb) {
      return { label: this.label(Math.max(0, this.last)), sim: 1, isNew: false }; // before any voice is known: speaker_1, which the first real voice becomes
    }
    const e = unit(emb);
    let best = -1, bestSim = -1;
    this.sums.forEach((c, i) => {
      const s = cosine(c.sum, e);
      if (s > bestSim) (best = i), (bestSim = s);
    });
    if (best >= 0 && (bestSim >= this.threshold || durMs < this.shortMs)) {
      // Only longer segments move the centroid; a short one would drag it off.
      if (durMs >= this.shortMs) {
        const c = this.sums[best];
        const w = durMs / 1000;
        c.sum = c.sum.map((x, i) => x + e[i] * w);
        c.weightMs += durMs;
      }
      this.last = best;
      return { label: this.label(best), sim: bestSim, isNew: false };
    }
    return this.open(e, durMs);
  }

  private open(e: number[], durMs: number): Assigned {
    this.sums.push({ sum: e.map((x) => x * (durMs / 1000)), weightMs: durMs });
    this.last = this.sums.length - 1;
    return { label: this.label(this.last), sim: 0, isNew: true };
  }
  private label = (i: number) => `speaker_${i + 1}`;

  /** Unit centroids with the speech time behind each, for profile matching. */
  centroids(): { label: string; vec: number[]; weightMs: number }[] {
    return this.sums.map((c, i) => ({ label: this.label(i), vec: unit(c.sum), weightMs: c.weightMs }));
  }
}

export type Profile = { id: string; vec: number[] };

/** Best profile for one voice, or null below the threshold. */
export function matchProfile(vec: ArrayLike<number>, profiles: Profile[], threshold = VOICE_MATCH_THRESHOLD()): { id: string; sim: number } | null {
  let best: { id: string; sim: number } | null = null;
  for (const p of profiles) {
    const sim = cosine(vec, p.vec);
    if (sim >= threshold && (!best || sim > best.sim)) best = { id: p.id, sim };
  }
  return best;
}

/** One-to-one: each speaker gets at most one profile and each profile at most one speaker (highest similarity first). */
export function assignProfiles(speakers: { label: string; vec: number[] }[], profiles: Profile[], threshold = VOICE_MATCH_THRESHOLD()): { label: string; id: string; sim: number }[] {
  const pairs = speakers.flatMap((s) => profiles.map((p) => ({ label: s.label, id: p.id, sim: cosine(s.vec, p.vec) }))).filter((x) => x.sim >= threshold).sort((a, b) => b.sim - a.sim);
  const out: { label: string; id: string; sim: number }[] = [];
  for (const x of pairs) if (!out.some((o) => o.label === x.label || o.id === x.id)) out.push(x);
  return out;
}

/**
 * Keeps live speaker names stable through the Stop-time clean-up. `finals[i]` is segment i's label from the whole-file
 * pass (numbered by first appearance), `lives[i]` the label it had live. A final speaker takes the live label most of its
 * lines carried (at least 60%, and not taken by a bigger speaker); the others get the next free number.
 */
export function alignLabels(finals: string[], lives: string[]): Map<string, string> {
  const votes = new Map<string, Map<string, number>>();
  finals.forEach((f, i) => {
    const m = votes.get(f) ?? new Map<string, number>();
    m.set(lives[i], (m.get(lives[i]) ?? 0) + 1);
    votes.set(f, m);
  });
  const total = new Map<string, number>();
  for (const f of finals) total.set(f, (total.get(f) ?? 0) + 1);
  const out = new Map<string, string>();
  const used = new Set<string>();
  for (const f of [...votes.keys()].sort((a, b) => total.get(b)! - total.get(a)!)) {
    const [top, n] = [...votes.get(f)!].sort((a, b) => b[1] - a[1])[0];
    if (/^speaker_\d+$/.test(top) && n / total.get(f)! >= 0.6 && !used.has(top)) (out.set(f, top), used.add(top));
  }
  let next = 1;
  for (const f of [...votes.keys()].sort()) {
    if (out.has(f)) continue;
    while (used.has(`speaker_${next}`)) next++;
    out.set(f, `speaker_${next}`);
    used.add(`speaker_${next}`);
  }
  return out;
}
