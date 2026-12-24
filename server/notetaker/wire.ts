/*
 * 7.3 MT-23: reads the Meet messages the notetaker needs: who is in the call, whose voice is which sound source, and
 * what is written in the chat. The messages are protocol buffers without a published description, so they are searched for the
 * few shapes below, wherever those sit; anything else is ignored.
 */
import { gunzipSync } from 'node:zlib';

type Field = [number, number | Buffer];
export type Heard = {
  /** Device in the call -> the name it shows. */
  names: [string, string][];
  /** Sound source -> device. */
  sources: [number, string][];
  chat: { id: string; at: number; name: string; text: string }[];
};

const DEVICE = /^spaces\/[\w-]+\/devices\/[\w-]+$/;
const MESSAGE = /^spaces\/[\w-]+\/messages\/[\w-]+$/;

/** The fields of one message; null when the bytes are not one. */
function fields(b: Buffer): Field[] | null {
  const out: Field[] = [];
  let i = 0;
  const number = () => {
    let n = 0;
    for (let k = 1; i < b.length; k *= 128) {
      const c = b[i++];
      n += (c & 127) * k;
      if (c < 128) return n;
      if (k > 2 ** 63) break;
    }
    return NaN;
  };
  while (i < b.length) {
    const key = number();
    const id = Math.floor(key / 8);
    if (!id) return null; // also NaN
    if (key % 8 === 0) out.push([id, number()]);
    else if (key % 8 === 2) {
      const n = number();
      if (!(i + n <= b.length)) return null;
      out.push([id, b.subarray(i, (i += n))]);
    } else if (key % 8 === 5) i += 4;
    else if (key % 8 === 1) i += 8;
    else return null;
    if (i > b.length) return null;
  }
  return out;
}

const words = (v: number | Buffer | undefined) => (Buffer.isBuffer(v) ? v.toString('utf8') : '');

function search(b: Buffer, out: Heard, depth = 0) {
  const all = depth < 24 && b.length > 1 ? fields(b) : null;
  if (!all) return;
  const get = (id: number) => all.find((f) => f[0] === id)?.[1];
  const inner = (id: number, sub: number) => {
    const v = get(id);
    return words(Buffer.isBuffer(v) ? fields(v)?.find((f) => f[0] === sub)?.[1] : undefined).trim();
  };
  const id = words(get(1));
  const name = words(get(2)).trim();
  if (DEVICE.test(id) && name && !name.includes('/')) out.names.push([id, name.slice(0, 80)]);
  const owner = words(get(6));
  if (DEVICE.test(owner) && /^\d+$/.test(words(get(4)))) out.sources.push([Number(words(get(4))), owner]);
  if (MESSAGE.test(id) && inner(5, 1)) out.chat.push({ id, at: Number(get(3)) || 0, name: inner(8, 1).slice(0, 80), text: inner(5, 1).slice(0, 4000) });
  for (const [, v] of all) if (Buffer.isBuffer(v)) search(v, out, depth + 1);
}

/** One message as it came: plain, packed, packed behind a small header, or as base64 text. */
export function read(bytes: Buffer): Heard {
  const out: Heard = { names: [], sources: [], chat: [] };
  const plain = /^[\w+/=\s-]+$/.test(bytes.toString('latin1', 0, 200)) ? Buffer.from(bytes.toString('latin1'), 'base64') : bytes;
  const packed = plain.indexOf(Buffer.from([0x1f, 0x8b, 8]));
  try {
    search(packed >= 0 && packed < 16 ? gunzipSync(plain.subarray(packed)) : plain, out);
  } catch {
    // not something it can read
  }
  return out;
}
