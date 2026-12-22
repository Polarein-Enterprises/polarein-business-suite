/*
 * Parses one uploaded file in its own process (started by parse-worker.ts, which limits its memory and time): a hostile file
 * ends this process, not the server. Plain CommonJS, so the built app runs it as it is. Only plain, capped values go back.
 */
const CELL = 32_767; // Excel's own limit
const TOTAL = 30_000_000; // characters in all cells together

/** An Excel date as the calendar date it shows (exceljs gives UTC dates): "2026-01-05", with "T10:30" when it has a time. */
function excelDate(d) {
  if (Number.isNaN(d.getTime())) return "";
  const iso = d.toISOString();
  const time = iso.slice(11, 16);
  if (iso.startsWith("1899-12-3")) return time; // a time-only cell
  return time === "00:00" ? iso.slice(0, 10) : `${iso.slice(0, 10)}T${time}`;
}

function cellText(v) {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return excelDate(v);
  if (typeof v === "number" || typeof v === "string") return String(v);
  if (typeof v === "boolean") return v ? "true" : "false";
  if ("richText" in v) return v.richText.map((r) => r.text).join("");
  if ("formula" in v || "sharedFormula" in v) return cellText(v.result);
  if ("hyperlink" in v) return typeof v.text === "string" ? v.text : cellText(v.text);
  return ""; // { error } cells and anything else
}

/** Each sheet as rows of text. One row and one column past the limits are kept, so the caller still sees "too many" and says so. */
async function xlsx({ bytes, maxSheets, maxRows, maxColumns }) {
  const ExcelJS = require("exceljs");
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength));
  let total = 0;
  return wb.worksheets.slice(0, maxSheets).map((ws) => {
    const matrix = [];
    const lines = [];
    ws.eachRow({ includeEmpty: false }, (row) => {
      if (matrix.length > maxRows + 1) return;
      const vals = row.values;
      const out = [];
      for (let c = 1; c < vals.length; c++) {
        const text = cellText(vals[c]).trim().slice(0, CELL);
        if (c <= maxColumns) out.push(text);
        else if (text) {
          out[maxColumns] = text;
          break;
        } else out[maxColumns] = "";
      }
      for (const t of out) total += t.length;
      if (total > TOTAL) throw new Error("too much text");
      matrix.push(out);
      lines.push(row.number);
    });
    return { name: String(ws.name), matrix, lines };
  });
}

/** The separator a CSV uses: whichever of comma, semicolon and tab its first line has most of, outside quotes. */
function separatorOf(text) {
  const count = { ",": 0, ";": 0, "\t": 0 };
  let quoted = false;
  for (const ch of text) {
    if (ch === '"') quoted = !quoted;
    else if (!quoted && (ch === "\n" || ch === "\r")) break;
    else if (!quoted && ch in count) count[ch]++;
  }
  return Object.entries(count).reduce((best, x) => (x[1] > best[1] ? x : best))[0];
}

/**
 * .csv (RFC 4180: BOM, quoted separators and newlines; comma, semicolon or tab) or .tsv as rows of text, blank rows left out,
 * `lines` the line of the file each starts on. Reading stops one row past the limit and a row keeps one field past it, so the
 * caller still sees "too many" and says so, and nothing bigger is ever held.
 */
async function csv({ bytes, tsv, maxRows, maxColumns }) {
  let text;
  try {
    text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
  } catch {
    text = new TextDecoder("windows-1252").decode(bytes); // what Excel writes for "CSV"
  }
  text = text.replace(/^\uFEFF/, "");
  const sep = tsv ? "\t" : separatorOf(text);
  const matrix = [];
  const lines = [];
  let row = [];
  let filled = false;
  let field = "";
  let quoted = false;
  let line = 1;
  let start = 1;
  const endField = () => {
    const has = field.trim() !== "";
    if (has) filled = true;
    if (row.length < maxColumns) row.push(field);
    else if (has || row.length === maxColumns) row[maxColumns] = field;
    field = "";
  };
  const endRow = () => {
    endField();
    if (filled) {
      matrix.push(row);
      lines.push(start);
    }
    row = [];
    filled = false;
  };
  let i = 0;
  for (; i < text.length && matrix.length < maxRows + 2; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch !== '"') {
        if (ch === "\n" || (ch === "\r" && text[i + 1] !== "\n")) line++;
        field += ch;
      } else if (text[i + 1] === '"') (field += '"'), i++;
      else quoted = false;
    } else if (ch === '"' && !tsv) quoted = true;
    else if (ch === sep) endField();
    else if (ch === "\n" || (ch === "\r" && (!tsv || text[i + 1] === "\n"))) {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      endRow();
      start = ++line;
    } else field += ch;
  }
  if (i === text.length && (field || row.length)) endRow();
  return { matrix, lines };
}

async function heic({ bytes, maxPixels }) {
  // libheif's own reading of the size, before anything is decoded to pixels: what it says is what it would allocate.
  const libheif = require(require.resolve("libheif-js/wasm-bundle", { paths: [require.resolve("heic-decode", { paths: [require.resolve("heic-convert")] })] }));
  const images = new libheif.HeifDecoder().decode(bytes);
  if (!images.length) throw new Error("no image");
  if (images.some((i) => i.get_width() * i.get_height() > maxPixels)) return { tooLarge: true };
  const convert = require("heic-convert");
  return { jpeg: new Uint8Array(await convert({ buffer: bytes, format: "JPEG", quality: 0.9 })) };
}

process.once("message", async (task) => {
  let answer;
  try {
    answer = { ok: await { xlsx, csv, heic }[task.kind](task) };
  } catch {
    answer = { failed: true };
  }
  process.send(answer, () => process.exit(0));
});
