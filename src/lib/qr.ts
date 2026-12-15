/*
 * A small QR code encoder: byte mode, error correction level L, versions 1–10 (up to 271 bytes). Returns the module
 * matrix (true = dark) or null when the text doesn't fit. No dependencies; the output was checked by decoding it with OpenCV (see more.test.ts for the structural checks).
 */
// [EC codewords per block, blocks in group 1, data per block, blocks in group 2, data per block] for level L, versions 1–10.
const BLOCKS = [[7, 1, 19, 0, 0], [10, 1, 34, 0, 0], [15, 1, 55, 0, 0], [20, 1, 80, 0, 0], [26, 1, 108, 0, 0], [18, 2, 68, 0, 0], [20, 2, 78, 0, 0], [24, 2, 97, 0, 0], [30, 2, 116, 0, 0], [18, 2, 68, 2, 69]];
const ALIGN = [[], [6, 18], [6, 22], [6, 26], [6, 30], [6, 34], [6, 22, 38], [6, 24, 42], [6, 26, 46], [6, 28, 50]];
export const QR_MAX_BYTES = 271;

const EXP = new Uint8Array(512);
const LOG = new Uint8Array(256);
for (let i = 0, x = 1; i < 255; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 256) x ^= 0x11d;
}
for (let i = 255; i < 512; i++) EXP[i] = EXP[i - 255];
const mul = (a: number, b: number) => (a && b ? EXP[LOG[a] + LOG[b]] : 0);

function rsRemainder(data: number[], n: number): number[] {
  let gen = [1];
  for (let i = 0; i < n; i++) {
    const next = new Array(gen.length + 1).fill(0);
    gen.forEach((c, j) => {
      next[j] ^= c;
      next[j + 1] ^= mul(c, EXP[i]);
    });
    gen = next;
  }
  const rem = new Array(n).fill(0);
  for (const d of data) {
    const f = d ^ rem.shift()!;
    rem.push(0);
    for (let j = 0; j < n; j++) rem[j] ^= mul(gen[j + 1], f);
  }
  return rem;
}

/** The BCH remainder used by format and version info. */
function bch(value: number, poly: number, bits: number): number {
  let r = value << bits;
  const top = 31 - Math.clz32(poly);
  for (let i = 31 - Math.clz32(r); i >= top; i--) if (r & (1 << i)) r ^= poly << (i - top);
  return (value << bits) | r;
}

export function qrMatrix(text: string): boolean[][] | null {
  const bytes = [...new TextEncoder().encode(text)];
  let ver = 0;
  for (let v = 1; v <= 10; v++) {
    const [, g1, d1, g2, d2] = BLOCKS[v - 1];
    if (bytes.length + (v < 10 ? 2 : 3) <= g1 * d1 + g2 * d2) {
      ver = v;
      break;
    }
  }
  if (!ver || !bytes.length) return null;
  const [ecLen, g1, d1, g2, d2] = BLOCKS[ver - 1];
  const capacity = g1 * d1 + g2 * d2;

  // Bit stream: mode 0100, length, data, terminator, padding.
  const bits: number[] = [];
  const put = (v: number, n: number) => {
    for (let i = n - 1; i >= 0; i--) bits.push((v >> i) & 1);
  };
  put(4, 4);
  put(bytes.length, ver < 10 ? 8 : 16);
  bytes.forEach((b) => put(b, 8));
  put(0, Math.min(4, capacity * 8 - bits.length));
  while (bits.length % 8) bits.push(0);
  const data: number[] = [];
  for (let i = 0; i < bits.length; i += 8) data.push(parseInt(bits.slice(i, i + 8).join(""), 2));
  for (let pad = 0xec; data.length < capacity; pad ^= 0xec ^ 0x11) data.push(pad);

  // Split into blocks, add error correction, interleave.
  const sizes = [...Array(g1).fill(d1), ...Array(g2).fill(d2)] as number[];
  let at = 0;
  const dataBlocks = sizes.map((n) => data.slice(at, (at += n)));
  const ecBlocks = dataBlocks.map((b) => rsRemainder(b, ecLen));
  const out: number[] = [];
  for (let i = 0; i < Math.max(d1, d2); i++) for (const b of dataBlocks) if (i < b.length) out.push(b[i]);
  for (let i = 0; i < ecLen; i++) for (const b of ecBlocks) out.push(b[i]);
  const stream: number[] = [];
  out.forEach((b) => put2(stream, b));
  for (let i = 0; i < (ver >= 2 && ver <= 6 ? 7 : 0); i++) stream.push(0);

  const size = 17 + ver * 4;
  const m: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const fn: boolean[][] = Array.from({ length: size }, () => Array(size).fill(false));
  const set = (r: number, c: number, dark: boolean) => {
    if (r >= 0 && c >= 0 && r < size && c < size) {
      m[r][c] = dark;
      fn[r][c] = true;
    }
  };
  const finder = (r0: number, c0: number) => {
    for (let r = -1; r <= 7; r++) for (let c = -1; c <= 7; c++) set(r0 + r, c0 + c, r >= 0 && r <= 6 && c >= 0 && c <= 6 && (r === 0 || r === 6 || c === 0 || c === 6 || (r >= 2 && r <= 4 && c >= 2 && c <= 4)));
  };
  finder(0, 0);
  finder(0, size - 7);
  finder(size - 7, 0);
  for (let i = 8; i < size - 8; i++) {
    set(6, i, i % 2 === 0);
    set(i, 6, i % 2 === 0);
  }
  const al = ALIGN[ver - 1];
  for (const r of al) for (const c of al) if (!((r === 6 && c === 6) || (r === 6 && c === al.at(-1)! && al.length > 1 && c === size - 7) || (c === 6 && r === size - 7))) for (let dr = -2; dr <= 2; dr++) for (let dc = -2; dc <= 2; dc++) set(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
  set(size - 8, 8, true); // the dark module
  // Reserve the format areas, then draw version info.
  for (let i = 0; i < 9; i++) {
    if (!fn[8][i]) set(8, i, false);
    if (!fn[i][8]) set(i, 8, false);
  }
  for (let i = 0; i < 8; i++) {
    set(8, size - 1 - i, false);
    set(size - 1 - i, 8, false);
  }
  set(size - 8, 8, true);
  if (ver >= 7) {
    const info = bch(ver, 0x1f25, 12);
    for (let i = 0; i < 18; i++) {
      const dark = ((info >> i) & 1) === 1;
      set(Math.floor(i / 3), size - 11 + (i % 3), dark);
      set(size - 11 + (i % 3), Math.floor(i / 3), dark);
    }
  }

  // Place the data bits in the zigzag, then pick the mask with the lowest penalty.
  const cells: [number, number][] = [];
  for (let c = size - 1, up = true; c > 0; c -= 2, up = !up) {
    if (c === 6) c--;
    for (let k = 0; k < size; k++) {
      const r = up ? size - 1 - k : k;
      for (const cc of [c, c - 1]) if (!fn[r][cc]) cells.push([r, cc]);
    }
  }
  const MASKS = [(r: number, c: number) => (r + c) % 2 === 0, (r: number) => r % 2 === 0, (_: number, c: number) => c % 3 === 0, (r: number, c: number) => (r + c) % 3 === 0, (r: number, c: number) => (Math.floor(r / 2) + Math.floor(c / 3)) % 2 === 0, (r: number, c: number) => ((r * c) % 2) + ((r * c) % 3) === 0, (r: number, c: number) => (((r * c) % 2) + ((r * c) % 3)) % 2 === 0, (r: number, c: number) => (((r + c) % 2) + ((r * c) % 3)) % 2 === 0];
  const build = (mask: number) => {
    const g = m.map((row) => row.slice());
    cells.forEach(([r, c], i) => {
      g[r][c] = (stream[i] === 1) !== MASKS[mask](r, c);
    });
    const f = bch((1 << 3) | mask, 0x537, 10) ^ 0x5412; // level L = 01
    for (let i = 0; i < 15; i++) {
      const dark = ((f >> i) & 1) === 1;
      if (i < 6) g[i][8] = dark;
      else if (i < 8) g[i + 1][8] = dark;
      else if (i === 8) g[8][7] = dark;
      else g[8][14 - i] = dark;
      if (i < 8) g[8][size - 1 - i] = dark;
      else g[size - 15 + i][8] = dark;
    }
    g[size - 8][8] = true;
    return g;
  };
  let best: boolean[][] | null = null;
  let bestScore = Infinity;
  for (let mask = 0; mask < 8; mask++) {
    const g = build(mask);
    const s = penalty(g);
    if (s < bestScore) [best, bestScore] = [g, s];
  }
  return best;
}

function put2(a: number[], b: number) {
  for (let i = 7; i >= 0; i--) a.push((b >> i) & 1);
}

function penalty(g: boolean[][]): number {
  const n = g.length;
  let p = 0;
  const line = (get: (i: number) => boolean) => {
    for (let i = 0, run = 1; i < n; i++) {
      if (i && get(i) === get(i - 1)) {
        run++;
        if (run === 5) p += 3;
        else if (run > 5) p++;
      } else run = 1;
    }
    for (let i = 0; i + 10 < n; i++) {
      const w = Array.from({ length: 11 }, (_, k) => (get(i + k) ? 1 : 0)).join("");
      if (w === "10111010000" || w === "00001011101") p += 40;
    }
  };
  for (let a = 0; a < n; a++) {
    line((i) => g[a][i]);
    line((i) => g[i][a]);
  }
  for (let r = 0; r < n - 1; r++) for (let c = 0; c < n - 1; c++) if (g[r][c] === g[r][c + 1] && g[r][c] === g[r + 1][c] && g[r][c] === g[r + 1][c + 1]) p += 3;
  const dark = g.flat().filter(Boolean).length;
  p += Math.floor(Math.abs((dark * 100) / (n * n) - 50) / 5) * 10;
  return p;
}
