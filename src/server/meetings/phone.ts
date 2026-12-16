/*
 * 7.3 MT-22 stub: calls on company numbers arrive from the phone-system connector (7.9 AU-10) as the payload below and
 * would enter the same pipeline as an uploaded recording. That connector doesn't exist, so nothing is created:
 * a valid payload answers "Phone connector not set up". When 7.9 lands, replace the body of receivePhoneCall with
 * a download of recordingUrl into startRecordingUpload({ mode: "phone_call", phoneNumber: counterparty }).
 */
import { z } from "zod";

export const PHONE_NOT_SET_UP = "Phone connector not set up. Upload the call's recording instead (Upload recording, Phone call).";

export const phoneCallSchema = z.object({
  provider: z.string().trim().min(1).max(60),
  callId: z.string().trim().min(1).max(200),
  /** The firm's number and the other party's. */
  companyNumber: z.string().trim().min(3).max(40),
  counterparty: z.string().trim().min(3).max(40),
  direction: z.enum(["inbound", "outbound"]),
  startedAt: z.coerce.date(),
  durationSec: z.number().int().min(0).max(86_400),
  recordingUrl: z.url(),
  /** Two channels give "Us" and "Them" directly; mono leaves it to the speech provider. */
  channels: z.enum(["stereo", "mono"]).default("mono"),
});
export type PhoneCall = z.infer<typeof phoneCallSchema>;

export type PhoneResult = { ok: false; state: "invalid" | "not_set_up"; message: string };

export function receivePhoneCall(raw: unknown): PhoneResult {
  const p = phoneCallSchema.safeParse(raw);
  if (!p.success) return { ok: false, state: "invalid", message: p.error.issues[0]?.message ?? "The call details are incomplete." };
  return { ok: false, state: "not_set_up", message: PHONE_NOT_SET_UP };
}
