/*
 * 7.3: meeting notes as pictures for an email. Gmail and Outlook drop web fonts, so the only way the notes arrive in the
 * font the sender picked is to draw them. The sender's browser does it, with the faces the page already uses (Hindi
 * included). One picture per heading; each carries its words as alt text. Browser only, except `wrap` and `itemsFrom`'s types.
 */
export type Run = { text: string; bold?: boolean; quiet?: boolean };
export type Item = { kind: "heading" | "subheading" | "text"; mark: "" | "•" | "box" | "done" | (string & {}); depth: number; runs: Run[] };
export type Picture = { blob: Blob; alt: string };

/** Lines of words no wider than `width`; a word that is too long by itself is cut. */
export function wrap(runs: Run[], width: number, measure: (r: Run) => number): Run[][] {
  const lines: Run[][] = [[]];
  let used = 0;
  const words = runs.flatMap((r) => r.text.split(/(\s+)/).filter(Boolean).map((text) => ({ ...r, text: /^\s+$/.test(text) ? " " : text })));
  for (const word of words) {
    const w = measure(word);
    if (used && used + w > width) (lines.push([]), (used = 0));
    if (word.text === " " && !used) continue;
    if (w <= width) (lines.at(-1)!.push(word), (used += w));
    else
      for (const ch of new Intl.Segmenter().segment(word.text)) {
        const c = { ...word, text: ch.segment };
        const cw = measure(c);
        if (used && used + cw > width) (lines.push([]), (used = 0));
        (lines.at(-1)!.push(c), (used += cw));
      }
  }
  return lines;
}

/** The notes' exported HTML (/api/meetings/<id>/notes?format=doc) as a flat outline. Links to the recording's moments are left out. */
export function itemsFrom(html: string): Item[] {
  const body = new DOMParser().parseFromString(html, "text/html").body;
  body.querySelectorAll('a[href*="?seg="], script, style').forEach((a) => a.remove());
  const out: Item[] = [];
  const runsOf = (n: Node, s: Omit<Run, "text"> = {}): Run[] => {
    if (n.nodeType === Node.TEXT_NODE) return n.textContent ? [{ ...s, text: n.textContent }] : [];
    if (!(n instanceof Element)) return [];
    if (n.tagName === "BR") return [{ ...s, text: " " }];
    if (/^(UL|OL)$/.test(n.tagName)) return []; // sub-points are items of their own
    const at = { bold: s.bold || /^(STRONG|B)$/.test(n.tagName), quiet: s.quiet || n.getAttribute("data-value") === "gray" };
    return [...n.childNodes].flatMap((c) => runsOf(c, at));
  };
  const put = (el: Element, kind: Item["kind"], mark: Item["mark"], depth: number) => {
    const runs = runsOf(el);
    if (runs.some((r) => r.text.trim())) out.push({ kind, mark, depth, runs });
  };
  const walk = (parent: Element, depth: number) => {
    for (const el of parent.children) {
      if (/^H[12]$/.test(el.tagName)) put(el, "heading", "", 0);
      else if (/^H[3-6]$/.test(el.tagName)) put(el, "subheading", "", depth);
      else if (/^(UL|OL)$/.test(el.tagName))
        [...el.children].forEach((li, i) => {
          const box = li.querySelector<HTMLInputElement>(":scope > input[type=checkbox]");
          put(li, "text", box ? (box.hasAttribute("checked") ? "done" : "box") : el.tagName === "OL" ? `${(Number(el.getAttribute("start")) || 1) + i}.` : "•", depth);
          li.querySelectorAll(":scope > ul, :scope > ol").forEach((sub) => walk({ children: [sub] } as unknown as Element, depth + 1));
        });
      else if (el.tagName === "TABLE") el.querySelectorAll("tr").forEach((tr) => out.push({ kind: "text", mark: "", depth, runs: [{ text: [...tr.children].map((c) => c.textContent?.trim()).join("  |  ") }] }));
      else if (/^(DIV|DETAILS|SECTION|BLOCKQUOTE)$/.test(el.tagName) && el.querySelector(":scope > p, :scope > ul, :scope > ol, :scope > h2, :scope > h3")) walk(el, depth);
      else put(el, "text", "", depth + (Number(el.getAttribute("data-nesting-level")) || 0));
    }
  };
  walk(body, 0);
  return out;
}

const W = 480; // CSS px; phones show it at about three quarters, so the text stays readable
const PAD = 6;
const SCALE = 2;
const MAX_H = 800; // Outlook cuts pictures taller than 1728 px

type Style = { font: string; bold: string; size: number; line: number; before: number; ink: string };

/** Draws the notes. `faces`: the CSS font-family values of the notes on the page (notesProps), variables allowed. */
export async function drawNotes(items: Item[], faces: { text: string; heading: string; subheading: string; hand: boolean }): Promise<Picture[]> {
  // The browser turns the variables into real family names.
  const probe = document.body.appendChild(document.createElement("span"));
  const real = (stack: string) => ((probe.style.fontFamily = stack), getComputedStyle(probe).fontFamily);
  const [text, heading, subheading] = [real(faces.text), real(faces.heading), real(faces.subheading)];
  probe.remove();
  const root = document.documentElement;
  const hue = root.dataset.accent === "mono" ? "" : getComputedStyle(root).getPropertyValue("--accent-h").trim();
  const ink = "#1f1f1f";
  const h = faces.hand;
  const styles: Record<Item["kind"], Style> = {
    heading: { font: `${h ? 400 : 700} ${h ? 28 : 23}px ${heading}`, bold: `${h ? 400 : 700} ${h ? 28 : 23}px ${heading}`, size: h ? 28 : 23, line: h ? 40 : 32, before: 22, ink: h && hue ? `oklch(0.48 0.17 ${hue})` : ink },
    subheading: { font: `600 18px ${subheading}`, bold: `700 18px ${subheading}`, size: 18, line: 27, before: 14, ink },
    text: { font: `${h ? 300 : 400} ${h ? 18 : 16}px ${text}`, bold: `${h ? 400 : 600} ${h ? 18 : 16}px ${text}`, size: h ? 18 : 16, line: h ? 28 : 25, before: 5, ink },
  };
  // Each face loads only the letters it is asked for, so ask for the words that are really there.
  await Promise.all(items.flatMap((i) => [styles[i.kind].font, styles[i.kind].bold].map((f) => document.fonts.load(f, i.runs.map((r) => r.text).join("") + "•0123456789."))));

  const ctx = document.createElement("canvas").getContext("2d")!;
  const measure = (s: Style) => (r: Run) => ((ctx.font = r.bold ? s.bold : s.font), ctx.measureText(r.text).width);
  const laid = items.map((i) => {
    const s = styles[i.kind];
    const x = PAD + i.depth * 22 + (i.mark ? 22 : 0);
    const lines = wrap(i.runs, W - PAD - x, measure(s));
    return { i, s, x, lines, height: s.before + lines.length * s.line + (i.kind === "heading" ? 10 : 0) };
  });

  const parts: (typeof laid)[] = [];
  let used = 0;
  for (const l of laid) {
    if (!parts.length || l.i.kind === "heading" || used + l.height > MAX_H) (parts.push([]), (used = 0));
    (parts.at(-1)!.push(l), (used += l.height));
  }
  return Promise.all(
    parts.map(async (part) => {
      const canvas = document.createElement("canvas");
      canvas.width = W * SCALE;
      canvas.height = Math.ceil(part.reduce((n, l) => n + l.height, 0)) * SCALE;
      const c = canvas.getContext("2d")!;
      c.scale(SCALE, SCALE);
      c.fillStyle = "#fff";
      c.fillRect(0, 0, W, canvas.height);
      c.textBaseline = "alphabetic";
      let y = 0;
      for (const { i, s, x, lines, height } of part) {
        const base = (n: number) => y + s.before + n * s.line + s.line * 0.68;
        c.fillStyle = c.strokeStyle = s.ink;
        if (i.mark === "box" || i.mark === "done") {
          c.lineWidth = 1.4;
          c.beginPath();
          c.roundRect(x - 21, base(0) - 12, 13, 13, 3);
          if (i.mark === "done") (c.moveTo(x - 18, base(0) - 5.5), c.lineTo(x - 15.5, base(0) - 2.5), c.lineTo(x - 10.5, base(0) - 9.5));
          c.stroke();
        } else if (i.mark === "•") {
          c.beginPath();
          c.arc(x - 13, base(0) - s.size * 0.3, 2.2, 0, 7);
          c.fill();
        } else if (i.mark) ((c.font = s.font), c.fillText(i.mark, x - 21, base(0)));
        let right = x;
        lines.forEach((line, n) => {
          let at = x;
          for (const r of line) {
            c.font = r.bold ? s.bold : s.font;
            c.fillStyle = r.quiet ? "#6b6b6b" : s.ink;
            c.fillText(r.text, at, base(n));
            at += c.measureText(r.text).width;
          }
          right = Math.max(right, at);
        });
        if (i.kind === "heading" && h) {
          // The pen stroke under a heading, as on the page.
          const u = base(lines.length - 1) + 11;
          c.lineCap = "round";
          c.lineWidth = 1.8;
          c.beginPath();
          c.moveTo(x - 1, u);
          c.quadraticCurveTo(x + (right - x) * 0.4, u - 3.5, Math.min(right + 8, W - 2), u - 1.5);
          c.stroke();
        }
        y += height;
      }
      const blob = await new Promise<Blob>((ok, no) => canvas.toBlob((b) => (b ? ok(b) : no(new Error("The notes couldn't be drawn."))), "image/png"));
      const sign = { box: "☐ ", done: "☑ " } as Record<string, string>;
      return { blob, alt: part.map((l) => `${sign[l.i.mark] ?? (l.i.mark ? `${l.i.mark} ` : "")}${l.i.runs.map((r) => r.text).join("").replace(/\s+/g, " ").trim()}`).join("\n") };
    }),
  );
}
