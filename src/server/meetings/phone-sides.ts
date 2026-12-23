/*
 * 7.9 AU-10, MT-7: a recording the phone connector brought in with one side on each channel is transcribed side by side, so
 * "Us" and "Them" come from the channels. Which channel is ours is noted by the connector (meetings.options.phoneUs), from the
 * call's direction. A file someone uploads by hand has no such note and is treated as before. No "server-only" import.
 */
import { spawn } from "node:child_process";
import path from "node:path";
import { rm } from "node:fs/promises";
import { splitLong } from "../../lib/meetings/transcript";
import type { SttSegment } from "./providers";

const FFMPEG = () => process.env.FFMPEG_PATH ?? "ffmpeg";
const ARGS = ["-hide_banner", "-loglevel", "error", "-nostdin", "-y", "-protocol_whitelist", "file,pipe"];
const LIMIT_MS = () => Number(process.env.PBS_FFMPEG_TIMEOUT_MS) || 15 * 60_000;
/** A sample louder than this is sound (about -40 dB); a side needs a tenth of a second of it. */
const HEARD = 330;
const HEARD_SAMPLES = 1_600;
/** Under this share of difference the two channels are one and the same recording. */
const SAME = 0.1;

function ffmpeg(args: string[], onData?: (b: Buffer) => void) {
  return new Promise<void>((resolve, reject) => {
    const child = spawn(FFMPEG(), [...ARGS, ...args], { stdio: ["ignore", onData ? "pipe" : "ignore", "ignore"], timeout: LIMIT_MS(), killSignal: "SIGKILL" });
    child.stdout?.on("data", onData!);
    child.on("error", reject);
    child.on("close", (code) => (code === 0 ? resolve() : reject(new Error("ffmpeg could not read the recording"))));
  });
}

/** True for two channels that both carry sound and are not copies of each other. Read as a stream: hours never sit in memory. */
export async function twoSides(file: string): Promise<boolean> {
  const ffprobe = process.env.FFPROBE_PATH ?? "ffprobe";
  const channels = await new Promise<string>((resolve) => {
    const child = spawn(ffprobe, ["-v", "error", "-protocol_whitelist", "file,pipe", "-select_streams", "a:0", "-show_entries", "stream=channels", "-of", "csv=p=0", file], { stdio: ["ignore", "pipe", "ignore"], timeout: LIMIT_MS(), killSignal: "SIGKILL" });
    let out = "";
    child.stdout.on("data", (b) => (out += b));
    child.on("error", () => resolve(""));
    child.on("close", () => resolve(out.trim()));
  });
  if (channels !== "2") return false;
  let [left, right, difference, total] = [0, 0, 0, 0];
  let rest: Buffer = Buffer.alloc(0);
  await ffmpeg(["-i", file, "-vn", "-ar", "16000", "-f", "s16le", "pipe:1"], (data) => {
    const b = rest.length ? Buffer.concat([rest, data]) : data;
    const whole = b.length - (b.length % 4);
    for (let i = 0; i < whole; i += 4) {
      const l = b.readInt16LE(i);
      const r = b.readInt16LE(i + 2);
      if (Math.abs(l) > HEARD) left++;
      if (Math.abs(r) > HEARD) right++;
      difference += Math.abs(l - r);
      total += Math.abs(l) + Math.abs(r);
    }
    rest = b.subarray(whole);
  });
  return left >= HEARD_SAMPLES && right >= HEARD_SAMPLES && difference > SAME * total;
}

/** Both sides' lines in the order spoken. A line is stored once a start time, so two lines that start together are 1 ms apart. */
export function mergeSides(us: SttSegment[], them: SttSegment[]): SttSegment[] {
  const all = [...us.map((s) => ({ ...s, speaker: "us" })), ...them.map((s) => ({ ...s, speaker: "them" }))]
    .filter((s) => s.text.trim())
    .flatMap((s) => splitLong(s))
    .sort((a, b) => a.startMs - b.startMs);
  let last = -1;
  return all.map((s) => {
    const startMs = Math.max(Math.round(s.startMs), last + 1);
    last = startMs;
    return { ...s, startMs, endMs: Math.max(startMs, s.endMs) };
  });
}

/**
 * The lines of a two-sided phone recording, or null when it is not one (no note of our channel, one channel, a silent or a
 * copied channel): then voices are separated as for any upload. `transcribe` is run on each side in turn.
 */
export async function transcribeSides(options: Record<string, unknown>, file: string, dir: string, transcribe: (side: string) => Promise<SttSegment[]>): Promise<SttSegment[] | null> {
  const us = options.phoneUs;
  if ((us !== 0 && us !== 1) || !(await twoSides(file))) return null;
  const sides = [us, 1 - us].map((channel) => ({ channel, file: path.join(dir, `side-${channel}.flac`) }));
  try {
    const heard: SttSegment[][] = [];
    for (const side of sides) {
      await ffmpeg(["-i", file, "-vn", "-af", `pan=mono|c0=c${side.channel}`, "-ar", "16000", side.file]);
      heard.push(await transcribe(side.file));
    }
    return mergeSides(heard[0]!, heard[1]!);
  } finally {
    for (const side of sides) await rm(side.file, { force: true });
  }
}
