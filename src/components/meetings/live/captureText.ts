/* 7.8: the sentences capture.ts throws (compared and tested there, so they stay English) as the screens draw them. */
import { useTranslations } from "next-intl";
import { BLOCKED_MIC, CALL_CANCELLED, CALL_NO_AUDIO, INSECURE, MIC_TIMEOUT, NO_MIC } from "./capture";

const UNSUPPORTED = "This browser can't record audio. Try Chrome, Edge or Safari.";
const KEYS: Record<string, string> = { [BLOCKED_MIC]: "blockedMic", [NO_MIC]: "noMic", [MIC_TIMEOUT]: "micTimeout", [CALL_CANCELLED]: "callCancelled", [CALL_NO_AUDIO]: "callNoAudio", [UNSUPPORTED]: "unsupported", [INSECURE]: "insecure" };

export function useCaptureText() {
  const t = useTranslations("meetings.capture");
  return (message: string) => (Object.hasOwn(KEYS, message) ? t(KEYS[message]) : message);
}
