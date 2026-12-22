import { hit } from "../rate-limit";

export const AUTH_FAIL_PER_MIN = 30;
const minute = () => new Date(Math.floor(Date.now() / 60_000) * 60_000);
const retryAfter = () => Math.max(1, Math.ceil((minute().getTime() + 60_000 - Date.now()) / 1000));

/** One more call by this token this minute. */
export async function tokenRate(tokenId: string, limit: number): Promise<{ limited: boolean; retryAfter: number }> {
  const n = await hit(`api-token:${tokenId}`, minute());
  return { limited: n > limit, retryAfter: retryAfter() };
}

/** One more failed authentication from this address this minute (null address: one shared bucket, which only slows failures). */
export async function authFailRate(ip: string | null): Promise<{ limited: boolean; retryAfter: number }> {
  const n = await hit(`api-authfail:${ip ?? "-"}`, minute());
  return { limited: n > AUTH_FAIL_PER_MIN, retryAfter: retryAfter() };
}
